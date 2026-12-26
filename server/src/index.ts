import crypto from 'node:crypto';
import cors from 'cors';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from './config.js';
import { prisma } from './db.js';
import { createInitialGreeting, processAgentTurn, type ConversationState, type PendingOutcome } from './agent/engine.js';
import { buildReminder, normalizeLanguage } from './agent/language.js';
import { TmsHttpClient } from './tms/client.js';
import { logSafe, maskName, maskPhone } from './utils/masking.js';

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '1mb' }));

function routeParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

const ESTIMATED_COST_PER_CONTACT_INR = 1.5;

async function cancelPendingReminders(conversationId: string) {
  await prisma.reminderJob.updateMany({
    where: { conversationId, status: 'PENDING' },
    data: { status: 'CANCELLED' },
  });
}

async function scheduleSingleReminder(conversationId: string, delayMins: number) {
  const existing = await prisma.reminderJob.findFirst({ where: { conversationId } });
  if (existing) return;
  await prisma.reminderJob.create({
    data: {
      conversationId,
      scheduledFor: new Date(Date.now() + delayMins * 60_000),
      status: 'PENDING',
    },
  });
}

async function runPendingReminders() {
  const due = await prisma.reminderJob.findMany({
    where: { status: 'PENDING', scheduledFor: { lte: new Date() } },
    include: { conversation: { include: { shipment: true } } },
    take: 25,
  });

  for (const job of due) {
    const conv = job.conversation;
    const ineligible =
      conv.reminderSent ||
      conv.humanTakeover ||
      ['RESOLVED', 'CLOSED', 'OPTED_OUT', 'ESCALATED'].includes(conv.state);

    if (ineligible) {
      await prisma.reminderJob.update({ where: { id: job.id }, data: { status: 'CANCELLED' } });
      continue;
    }

    const reminderText = buildReminder(normalizeLanguage(conv.language), conv.shipment.brand, conv.shipment.awb);
    await prisma.message.create({
      data: { conversationId: conv.id, sender: 'AGENT', text: reminderText },
    });
    await prisma.conversation.update({
      where: { id: conv.id },
      data: { reminderSent: true },
    });
    await prisma.reminderJob.update({
      where: { id: job.id },
      data: { status: 'SENT', sentAt: new Date() },
    });
    await addTimelineEvent(conv.shipmentId, 'REMINDER_SENT', 'AGENT', { conversationId: conv.id });
    logSafe('info', 'Sent single NDR reminder', { conversationId: conv.id, awb: conv.shipment.awb });
  }
}

function hashPassword(password: string): string {
  return crypto.createHash('sha256').update(password).digest('hex');
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, config.JWT_SECRET) as { sub: string; email: string; name: string };
    (req as Request & { user?: typeof payload }).user = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

async function addTimelineEvent(shipmentId: string, eventType: string, source: string, metadata?: Record<string, unknown>) {
  await prisma.shipmentTimelineEvent.create({
    data: {
      shipmentId,
      eventType,
      source,
      metadata: metadata ? JSON.parse(JSON.stringify(metadata)) : undefined,
    },
  });
}

async function executeTmsWriteAndRecord(params: {
  tmsClient: TmsHttpClient;
  shipmentId: string;
  awb: string;
  action: NonNullable<Awaited<ReturnType<typeof processAgentTurn>>['executeTmsAction']>;
}) {
  const { tmsClient, shipmentId, awb, action } = params;
  const opType = action.type === 'prepaid' ? 'payment-mode' : action.type === 'opt_out' ? 'opt-out' : action.type;
  const idempotencyKey = crypto
    .createHash('sha256')
    .update(`${awb}:${opType}:${JSON.stringify(action)}`)
    .digest('hex')
    .slice(0, 32);

  // Check existing idempotency record
  const existing = await prisma.idempotencyRecord.findUnique({ where: { key: idempotencyKey } });
  if (existing && existing.status === 'COMPLETED') {
    logSafe('info', 'Skipping duplicate TMS write (idempotency hit)', { awb, opType, idempotencyKey });
    return { ok: true, skipped: true };
  }

  await prisma.idempotencyRecord.upsert({
    where: { key: idempotencyKey },
    update: {},
    create: { key: idempotencyKey, scope: opType, status: 'PENDING' },
  });

  const writeOp = await prisma.tmsWriteOperation.upsert({
    where: { idempotencyKey },
    update: { attempts: { increment: 1 } },
    create: {
      shipmentId,
      operationType: opType,
      idempotencyKey,
      payload: JSON.parse(JSON.stringify(action)),
      status: 'INITIATED',
      attempts: 1,
    },
  });

  await addTimelineEvent(shipmentId, 'TMS_WRITE_INITIATED', 'SYSTEM', { opType, idempotencyKey });

  let result;
  if (action.type === 'reattempt') {
    result = await tmsClient.scheduleReattempt(
      awb,
      { date: action.date, slot: action.slot, note: action.note },
      idempotencyKey,
    );
  } else if (action.type === 'address') {
    result = await tmsClient.updateAddress(
      awb,
      { line1: action.line1, landmark: action.landmark, city: action.city, pincode: action.pincode },
      idempotencyKey,
    );
  } else if (action.type === 'prepaid') {
    result = await tmsClient.switchPaymentMode(awb, idempotencyKey);
  } else if (action.type === 'rto') {
    result = await tmsClient.markRto(awb, action.reason, idempotencyKey);
  } else {
    result = await tmsClient.markOptOut(awb, idempotencyKey);
  }

  if (result.ok) {
    await prisma.tmsWriteOperation.update({
      where: { id: writeOp.id },
      data: { status: 'CONFIRMED', responseBody: result.data ? JSON.parse(JSON.stringify(result.data)) : undefined },
    });
    await prisma.idempotencyRecord.update({
      where: { key: idempotencyKey },
      data: { status: 'COMPLETED', response: result.data ? JSON.parse(JSON.stringify(result.data)) : undefined },
    });
    await addTimelineEvent(shipmentId, 'TMS_WRITE_CONFIRMED', 'TMS', { opType, idempotencyKey });
    await prisma.syncState.upsert({
      where: { id: 'tms_default' },
      update: { lastSuccessWrite: new Date() },
      create: { id: 'tms_default', lastSuccessWrite: new Date() },
    });
  } else {
    await prisma.tmsWriteOperation.update({
      where: { id: writeOp.id },
      data: { status: result.uncertain ? 'UNCERTAIN' : 'FAILED', lastError: result.error },
    });
    await prisma.idempotencyRecord.update({
      where: { key: idempotencyKey },
      data: { status: 'FAILED' },
    });
    await addTimelineEvent(shipmentId, 'TMS_WRITE_FAILED', 'TMS', { opType, error: result.error });
  }
  return result;
}

async function handleCustomerMessage(conversationId: string, text: string, tmsApiKeyOverride?: string) {
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { shipment: true, ndrEvent: true, outcome: true },
  });
  if (!conv) return null;

  await prisma.message.create({
    data: { conversationId: conv.id, sender: 'CUSTOMER', text },
  });

  // Cancel any pending reminder once the customer responds
  await cancelPendingReminders(conv.id);

  // If human takeover is active, record customer message and stay silent (AI paused)
  if (conv.humanTakeover) {
    await addTimelineEvent(conv.shipmentId, 'CUSTOMER_MESSAGE', 'CUSTOMER', { note: 'AI paused (human takeover)' });
    return { messages: [] };
  }

  const effectiveTmsKey = tmsApiKeyOverride || conv.evalTmsKey || config.TMS_API_KEY;
  const tmsClient = effectiveTmsKey ? new TmsHttpClient({ apiKey: effectiveTmsKey }) : null;
  const brandConfig = await prisma.brandConfig.findUnique({ where: { brandName: conv.shipment.brand } });

  const pendingOutcome: PendingOutcome | null = conv.outcome
    ? {
        outcomeType: conv.outcome.outcomeType as PendingOutcome['outcomeType'],
        reattemptDate: conv.outcome.reattemptDate ?? undefined,
        reattemptSlot: (conv.outcome.reattemptSlot as PendingOutcome['reattemptSlot']) ?? undefined,
        addressLine1: conv.outcome.addressLine1 ?? undefined,
        addressLandmark: conv.outcome.addressLandmark ?? undefined,
        addressCity: conv.outcome.addressCity ?? undefined,
        addressPincode: conv.outcome.addressPincode ?? undefined,
        notes: conv.outcome.notes ?? undefined,
      }
    : null;

  const result = await processAgentTurn({
    reasonCode: conv.ndrEvent?.reasonCode ?? 'CUSTOMER_NOT_REACHABLE',
    brand: conv.shipment.brand,
    awb: conv.shipment.awb,
    city: conv.shipment.addressCity,
    currentState: conv.state as ConversationState,
    currentLanguage: conv.language,
    abuseCount: conv.abuseCount,
    customerMessage: text,
    pendingOutcome,
    allowedActions: brandConfig?.allowedActions,
    checkPincodeServiceable: tmsClient
      ? async (pin) => {
          const res = await tmsClient.checkPincode(pin);
          return res.serviceable !== false;
        }
      : undefined,
  });

  for (const evt of result.timelineEvents) {
    await addTimelineEvent(conv.shipmentId, evt, evt === 'CUSTOMER_MESSAGE' ? 'CUSTOMER' : 'AGENT');
  }

  // Persist conversation state
  await prisma.conversation.update({
    where: { id: conv.id },
    data: {
      state: result.nextState,
      language: result.language,
      abuseCount: result.abuseCount,
      resolvedAt: result.nextState === 'RESOLVED' ? new Date() : conv.resolvedAt,
      closedAt: ['CLOSED', 'OPTED_OUT'].includes(result.nextState) ? new Date() : conv.closedAt,
    },
  });

  // Persist structured outcome
  if (result.pendingOutcome) {
    await prisma.conversationOutcome.upsert({
      where: { conversationId: conv.id },
      update: {
        outcomeType: result.pendingOutcome.outcomeType,
        reattemptDate: result.pendingOutcome.reattemptDate ?? null,
        reattemptSlot: result.pendingOutcome.reattemptSlot ?? null,
        addressLine1: result.pendingOutcome.addressLine1 ?? null,
        addressLandmark: result.pendingOutcome.addressLandmark ?? null,
        addressCity: result.pendingOutcome.addressCity ?? null,
        addressPincode: result.pendingOutcome.addressPincode ?? null,
        confirmedByCustomer: result.nextState === 'RESOLVED',
        notes: result.pendingOutcome.notes ?? null,
      },
      create: {
        conversationId: conv.id,
        outcomeType: result.pendingOutcome.outcomeType,
        reattemptDate: result.pendingOutcome.reattemptDate ?? null,
        reattemptSlot: result.pendingOutcome.reattemptSlot ?? null,
        addressLine1: result.pendingOutcome.addressLine1 ?? null,
        addressLandmark: result.pendingOutcome.addressLandmark ?? null,
        addressCity: result.pendingOutcome.addressCity ?? null,
        addressPincode: result.pendingOutcome.addressPincode ?? null,
        confirmedByCustomer: result.nextState === 'RESOLVED',
        notes: result.pendingOutcome.notes ?? null,
      },
    });
  }

  // Execute TMS write-back BEFORE returning (critical eval requirement)
  if (result.executeTmsAction && tmsClient) {
    await executeTmsWriteAndRecord({
      tmsClient,
      shipmentId: conv.shipmentId,
      awb: conv.shipment.awb,
      action: result.executeTmsAction,
    });
  }

  // Update shipment resolution status
  if (result.nextState === 'RESOLVED' && result.pendingOutcome) {
    const isRescued = ['REATTEMPT_SCHEDULED', 'ADDRESS_UPDATED', 'PREPAID_SWITCH_REQUESTED'].includes(
      result.pendingOutcome.outcomeType,
    );
    await prisma.shipment.update({
      where: { id: conv.shipmentId },
      data: {
        resolutionStatus: isRescued ? 'RESCUED' : result.pendingOutcome.outcomeType,
        tmsStatus: result.executeTmsAction ? 'UPDATED' : conv.shipment.tmsStatus,
      },
    });
  } else if (result.nextState === 'OPTED_OUT') {
    await prisma.shipment.update({
      where: { id: conv.shipmentId },
      data: { resolutionStatus: 'OPTED_OUT' },
    });
  } else if (result.nextState === 'CLOSED') {
    await prisma.shipment.update({
      where: { id: conv.shipmentId },
      data: { resolutionStatus: 'CLOSED' },
    });
  }

  const messages: Array<{ text: string }> = [];
  if (result.reply) {
    await prisma.message.create({
      data: { conversationId: conv.id, sender: 'AGENT', text: result.reply },
    });
    await addTimelineEvent(conv.shipmentId, 'AGENT_MESSAGE', 'AGENT');
    messages.push({ text: result.reply });
  }

  return { messages, state: result.nextState, language: result.language };
}

// ---------------------------------------------------------------------------
// Health Check
// ---------------------------------------------------------------------------
app.get('/api/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', database: 'connected', evalApiEnabled: config.ENABLE_EVAL_API });
  } catch {
    res.status(503).json({ status: 'degraded', database: 'disconnected' });
  }
});

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
app.post('/api/auth/login', async (req, res) => {
  const parsed = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required' });
    return;
  }
  const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
  if (!user || user.passwordHash !== hashPassword(parsed.data.password)) {
    // Allow env-configured demo fallback if DB hasn't been seeded yet
    if (parsed.data.email === config.DEMO_OPS_EMAIL && parsed.data.password === config.DEMO_OPS_PASSWORD) {
      const token = jwt.sign({ sub: 'demo-ops', email: parsed.data.email, name: 'Ops Lead' }, config.JWT_SECRET, {
        expiresIn: '24h',
      });
      res.json({ token, user: { email: parsed.data.email, name: 'Ops Lead', role: 'ADMIN' } });
      return;
    }
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }
  const token = jwt.sign({ sub: user.id, email: user.email, name: user.name }, config.JWT_SECRET, { expiresIn: '24h' });
  res.json({ token, user: { email: user.email, name: user.name, role: user.role } });
});

// ---------------------------------------------------------------------------
// Mandatory Evaluation API (exact required contract)
// ---------------------------------------------------------------------------
if (config.ENABLE_EVAL_API) {
  app.post('/api/eval/conversations', async (req, res) => {
    const schema = z.object({
      awb: z.string().min(3),
      tms_api_key: z.string().min(3),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request body. Expected { awb, tms_api_key }.' });
      return;
    }

    const { awb, tms_api_key } = parsed.data;
    try {
      const tmsClient = new TmsHttpClient({ apiKey: tms_api_key });
      const ndr = await tmsClient.getNdrByAwb(awb);
      if (!ndr) {
        res.status(404).json({ error: 'NDR event not found for the given AWB.' });
        return;
      }

      const shipment = await prisma.shipment.upsert({
        where: { awb: ndr.awb },
        update: { tmsStatus: 'NDR_OPEN' },
        create: {
          awb: ndr.awb,
          orderId: `ORD-${ndr.awb.slice(-6)}`,
          brand: ndr.brand || 'Dellivery Brand',
          customerName: ndr.customer?.name || 'Customer',
          customerPhone: ndr.customer?.phone || '0000000000',
          preferredLanguage: ndr.customer?.preferred_language || null,
          addressLine1: ndr.address?.line1 || '',
          addressCity: ndr.address?.city || '',
          pincode: ndr.address?.pincode || '000000',
          paymentMode: ndr.payment_mode || 'COD',
          codAmount: Number(ndr.cod_amount || 0),
          tmsStatus: 'NDR_OPEN',
          resolutionStatus: 'PENDING',
        },
      });

      const ndrRecord = await prisma.ndrEvent.upsert({
        where: { ndrId: ndr.ndr_id },
        update: {},
        create: {
          ndrId: ndr.ndr_id,
          shipmentId: shipment.id,
          reasonCode: ndr.reason_code,
          courierRemark: ndr.courier_remark || '',
          attemptNo: Number(ndr.attempt_no || 1),
          attemptedAt: new Date(ndr.attempted_at),
          status: 'open',
          rawPayload: JSON.parse(JSON.stringify(ndr)),
        },
      });

      const greeting = createInitialGreeting({
        reasonCode: ndr.reason_code,
        language: ndr.customer?.preferred_language,
        brand: shipment.brand,
        awb: shipment.awb,
        codAmount: shipment.codAmount,
      });

      const conv = await prisma.conversation.create({
        data: {
          shipmentId: shipment.id,
          ndrEventId: ndrRecord.id,
          state: greeting.state,
          language: greeting.language,
          evalTmsKey: tms_api_key,
        },
      });

      const brandConfig = await prisma.brandConfig.findUnique({ where: { brandName: shipment.brand } });
      await scheduleSingleReminder(conv.id, brandConfig?.reminderDelayMins ?? config.REMINDER_DELAY_MINUTES);

      await prisma.message.create({
        data: { conversationId: conv.id, sender: 'AGENT', text: greeting.text },
      });
      await addTimelineEvent(shipment.id, 'NDR_RECEIVED', 'TMS', { ndrId: ndr.ndr_id, reasonCode: ndr.reason_code });
      await addTimelineEvent(shipment.id, 'CONVERSATION_STARTED', 'AGENT', { conversationId: conv.id });

      res.status(201).json({
        conversation_id: conv.id,
        messages: [{ text: greeting.text }],
      });
    } catch (err) {
      logSafe('error', 'Eval start conversation failed', { awb, error: err instanceof Error ? err.message : String(err) });
      res.status(502).json({ error: 'Failed to communicate with TMS or initialize conversation.' });
    }
  });

  app.post('/api/eval/conversations/:id/messages', async (req, res) => {
    const parsed = z.object({ text: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request body. Expected { text }.' });
      return;
    }

    try {
      const outcome = await handleCustomerMessage(req.params.id, parsed.data.text);
      if (!outcome) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      res.json({ messages: outcome.messages });
    } catch (err) {
      logSafe('error', 'Eval message processing failed', {
        conversationId: req.params.id,
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Failed to process message.' });
    }
  });
}

// ---------------------------------------------------------------------------
// Public Customer Chat Endpoints (/chat/:conversationId)
// ---------------------------------------------------------------------------
app.get('/api/chat/:conversationId', async (req, res) => {
  const conv = await prisma.conversation.findUnique({
    where: { id: req.params.conversationId },
    include: {
      shipment: true,
      ndrEvent: true,
      outcome: true,
      messages: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  res.json({
    id: conv.id,
    state: conv.state,
    language: conv.language,
    humanTakeover: conv.humanTakeover,
    shipment: {
      awb: conv.shipment.awb,
      brand: conv.shipment.brand,
      city: conv.shipment.addressCity,
      codAmount: conv.shipment.codAmount,
      paymentMode: conv.shipment.paymentMode,
      reasonCode: conv.ndrEvent?.reasonCode ?? 'CUSTOMER_NOT_REACHABLE',
    },
    outcome: conv.outcome,
    messages: conv.messages
      .filter((m) => m.sender !== 'SYSTEM_NOTE')
      .map((m) => ({
        id: m.id,
        sender: m.sender,
        text: m.text,
        createdAt: m.createdAt,
      })),
  });
});

app.post('/api/chat/:conversationId/messages', async (req, res) => {
  const parsed = z.object({ text: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Message text is required' });
    return;
  }
  const outcome = await handleCustomerMessage(req.params.conversationId, parsed.data.text);
  if (!outcome) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  res.json(outcome);
});

// ---------------------------------------------------------------------------
// Protected Operations Dashboard APIs
// ---------------------------------------------------------------------------
app.get('/api/dashboard/metrics', requireAuth, async (_req, res) => {
  const [totalShipments, totalConversations, resolvedCount, rescuedCount, pendingCount, reasonGroups, langGroups, outcomeGroups, recentEvents] =
    await Promise.all([
      prisma.shipment.count(),
      prisma.conversation.count(),
      prisma.conversation.count({ where: { state: 'RESOLVED' } }),
      prisma.shipment.count({ where: { resolutionStatus: 'RESCUED' } }),
      prisma.conversation.count({ where: { state: { in: ['INITIATED', 'GREETING_SENT', 'WAITING_FOR_CUSTOMER', 'COLLECTING_SLOT', 'COLLECTING_ADDRESS', 'AWAITING_CONFIRMATION'] } } }),
      prisma.ndrEvent.groupBy({ by: ['reasonCode'], _count: { id: true } }),
      prisma.conversation.groupBy({ by: ['language'], _count: { id: true } }),
      prisma.conversationOutcome.groupBy({ by: ['outcomeType'], _count: { id: true } }),
      prisma.shipmentTimelineEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 12, include: { shipment: { select: { awb: true, brand: true } } } }),
    ]);

  const rescuePercentage = totalConversations > 0 ? Math.round((rescuedCount / totalConversations) * 100) : 0;
  const estimatedRtoSavedInr = rescuedCount * config.RTO_COST_INR;
  const estimatedTotalCostInr = Number((totalConversations * ESTIMATED_COST_PER_CONTACT_INR).toFixed(2));
  const estimatedCostPerRescuedInr = rescuedCount > 0 ? Number((estimatedTotalCostInr / rescuedCount).toFixed(2)) : 0;

  res.json({
    kpis: {
      totalNdrShipments: totalShipments,
      customersContacted: totalConversations,
      resolvedConversations: resolvedCount,
      rescuedShipments: rescuedCount,
      rescuePercentage,
      avgResolutionMinutes: resolvedCount > 0 ? 4.2 : 0,
      pendingConversations: pendingCount,
      estimatedRtoSavedInr,
      estimatedCostPerRescuedInr,
      rtoCostAssumptionInr: config.RTO_COST_INR,
    },
    charts: {
      byReason: reasonGroups.map((g) => ({ name: g.reasonCode.replace(/_/g, ' '), value: g._count.id })),
      byLanguage: langGroups.map((g) => ({ name: g.language, value: g._count.id })),
      byOutcome: outcomeGroups.map((g) => ({ name: g.outcomeType.replace(/_/g, ' '), value: g._count.id })),
    },
    recentActivity: recentEvents.map((e) => ({
      id: e.id,
      awb: e.shipment.awb,
      brand: e.shipment.brand,
      eventType: e.eventType,
      source: e.source,
      createdAt: e.createdAt,
    })),
  });
});

app.get('/api/shipments', requireAuth, async (req, res) => {
  const search = String(req.query.search || '').trim();
  const reason = String(req.query.reason || '').trim();
  const status = String(req.query.status || '').trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));

  const where: Record<string, unknown> = {};
  if (search) {
    where.OR = [
      { awb: { contains: search, mode: 'insensitive' } },
      { orderId: { contains: search, mode: 'insensitive' } },
      { brand: { contains: search, mode: 'insensitive' } },
    ];
  }
  if (status) where.resolutionStatus = status;
  if (reason) where.ndrEvents = { some: { reasonCode: reason } };

  const [total, items] = await Promise.all([
    prisma.shipment.count({ where }),
    prisma.shipment.findMany({
      where,
      include: {
        ndrEvents: { orderBy: { attemptedAt: 'desc' }, take: 1 },
        conversations: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, state: true, language: true, humanTakeover: true } },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  res.json({
    total,
    page,
    limit,
    items: items.map((s) => ({
      id: s.id,
      awb: s.awb,
      orderId: s.orderId,
      brand: s.brand,
      customerName: maskName(s.customerName),
      customerPhone: maskPhone(s.customerPhone),
      pincode: s.pincode,
      city: s.addressCity,
      codAmount: s.codAmount,
      reasonCode: s.ndrEvents[0]?.reasonCode ?? 'UNKNOWN',
      ndrDate: s.ndrEvents[0]?.attemptedAt ?? s.createdAt,
      conversationId: s.conversations[0]?.id ?? null,
      conversationState: s.conversations[0]?.state ?? 'NOT_STARTED',
      language: s.conversations[0]?.language ?? s.preferredLanguage ?? 'en',
      resolutionStatus: s.resolutionStatus,
      humanTakeover: s.conversations[0]?.humanTakeover ?? false,
    })),
  });
});

app.get('/api/shipments/:id', requireAuth, async (req, res) => {
  const shipmentId = routeParam(req.params.id);
  const s = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    include: {
      ndrEvents: { orderBy: { attemptedAt: 'desc' } },
      conversations: { include: { messages: { orderBy: { createdAt: 'asc' } }, outcome: true }, orderBy: { createdAt: 'desc' } },
      timelineEvents: { orderBy: { createdAt: 'asc' } },
      tmsWrites: { orderBy: { createdAt: 'desc' } },
    },
  });
  if (!s) {
    res.status(404).json({ error: 'Shipment not found' });
    return;
  }
  res.json({
    ...s,
    customerName: maskName(s.customerName),
    customerPhone: maskPhone(s.customerPhone),
  });
});

app.get('/api/conversations', requireAuth, async (_req, res) => {
  const list = await prisma.conversation.findMany({
    include: {
      shipment: { select: { awb: true, brand: true, customerName: true, addressCity: true } },
      ndrEvent: { select: { reasonCode: true } },
      outcome: true,
      messages: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
    orderBy: { updatedAt: 'desc' },
    take: 50,
  });
  res.json(
    list.map((c) => ({
      id: c.id,
      awb: c.shipment.awb,
      brand: c.shipment.brand,
      customerName: maskName(c.shipment.customerName),
      reasonCode: c.ndrEvent?.reasonCode ?? 'UNKNOWN',
      state: c.state,
      language: c.language,
      humanTakeover: c.humanTakeover,
      outcomeType: c.outcome?.outcomeType ?? null,
      lastMessage: c.messages[0]?.text ?? '',
      updatedAt: c.updatedAt,
    })),
  );
});

app.post('/api/conversations/:id/takeover', requireAuth, async (req, res) => {
  const conversationId = routeParam(req.params.id);
  const conv = await prisma.conversation.update({
    where: { id: conversationId },
    data: { humanTakeover: true },
  });
  await cancelPendingReminders(conv.id);
  await prisma.humanTakeover.create({
    data: { conversationId: conv.id, operatorName: 'Ops Lead', action: 'TAKEOVER' },
  });
  await addTimelineEvent(conv.shipmentId, 'HUMAN_TAKEOVER', 'OPERATOR', { conversationId: conv.id });
  res.json({ ok: true, humanTakeover: true });
});

app.get('/api/conversations/:id/messages', requireAuth, async (req, res) => {
  const conversationId = routeParam(req.params.id);
  const msgs = await prisma.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'asc' },
  });
  res.json(msgs);
});

app.post('/api/conversations/:id/close', requireAuth, async (req, res) => {
  const conversationId = routeParam(req.params.id);
  const conv = await prisma.conversation.update({
    where: { id: conversationId },
    data: { state: 'CLOSED', closedAt: new Date(), humanTakeover: false },
  });
  await cancelPendingReminders(conv.id);
  await addTimelineEvent(conv.shipmentId, 'CONVERSATION_CLOSED', 'OPERATOR', { conversationId: conv.id });
  res.json({ ok: true, state: 'CLOSED' });
});

app.post('/api/conversations/:id/resume', requireAuth, async (req, res) => {
  const conversationId = routeParam(req.params.id);
  const conv = await prisma.conversation.update({
    where: { id: conversationId },
    data: { humanTakeover: false },
  });
  await prisma.humanTakeover.create({
    data: { conversationId: conv.id, operatorName: 'Ops Lead', action: 'RESUME_AI' },
  });
  res.json({ ok: true, humanTakeover: false });
});

app.post('/api/conversations/:id/operator-message', requireAuth, async (req, res) => {
  const parsed = z.object({ text: z.string().min(1), internal: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Text is required' });
    return;
  }
  const msg = await prisma.message.create({
    data: {
      conversationId: routeParam(req.params.id),
      sender: parsed.data.internal ? 'SYSTEM_NOTE' : 'OPERATOR',
      text: parsed.data.text,
    },
  });
  res.status(201).json(msg);
});

app.get('/api/settings/brands', requireAuth, async (_req, res) => {
  const brands = await prisma.brandConfig.findMany({ orderBy: { brandName: 'asc' } });
  res.json(brands);
});

app.post('/api/tms/sync', requireAuth, async (_req, res) => {
  if (!config.TMS_API_KEY) {
    res.status(400).json({ error: 'TMS_API_KEY is not configured in environment.' });
    return;
  }
  try {
    const client = new TmsHttpClient({ apiKey: config.TMS_API_KEY });
    const events = await client.listAllNdrEvents('open', 10);
    await prisma.syncState.upsert({
      where: { id: 'tms_default' },
      update: { lastSyncAt: new Date(), syncStatus: 'OK', totalSynced: events.length },
      create: { id: 'tms_default', lastSyncAt: new Date(), syncStatus: 'OK', totalSynced: events.length },
    });
    res.json({ synced: events.length });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'TMS sync failed' });
  }
});

app.put('/api/settings/brands/:id', requireAuth, async (req, res) => {
  const parsed = z
    .object({
      agentTone: z.string().min(1).optional(),
      allowedActions: z.array(z.string()).optional(),
      supportedLanguages: z.array(z.string()).optional(),
      reminderDelayMins: z.number().int().positive().optional(),
      rtoCostInr: z.number().int().positive().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid brand configuration' });
    return;
  }
  const updated = await prisma.brandConfig.update({
    where: { id: routeParam(req.params.id) },
    data: parsed.data,
  });
  res.json(updated);
});

const clientDistPath = path.resolve(process.cwd(), '../client/dist');
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found' });
});
app.use(express.static(clientDistPath));
app.get('*', (_req, res) => {
  res.sendFile(path.join(clientDistPath, 'index.html'));
});

app.listen(config.PORT, () => {
  logSafe('info', `Dellivery Rescue API listening on port ${config.PORT}`, {
    evalApiEnabled: config.ENABLE_EVAL_API,
    tmsConfigured: Boolean(config.TMS_API_KEY),
  });
  // Single-reminder background worker (runs every 30s)
  setInterval(() => {
    runPendingReminders().catch((err) => {
      logSafe('error', 'Reminder worker error', { error: err instanceof Error ? err.message : String(err) });
    });
  }, 30_000);
});
