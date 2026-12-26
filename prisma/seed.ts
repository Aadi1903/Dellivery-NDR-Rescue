import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

function hashPassword(password: string): string {
  return crypto.createHash('sha256').update(password).digest('hex');
}

async function main() {
  console.log('Seeding Dellivery NDR Rescue database...');

  // 1. Seed default ops user
  const opsEmail = process.env.DEMO_OPS_EMAIL || 'ops@dellivery.in';
  const opsPassword = process.env.DEMO_OPS_PASSWORD || 'dellivery123';
  await prisma.user.upsert({
    where: { email: opsEmail },
    update: {},
    create: {
      email: opsEmail,
      name: 'Ritu Malhotra (Ops)',
      passwordHash: hashPassword(opsPassword),
      role: 'ADMIN',
    },
  });

  // 2. Seed from actual pilot pack ndr_events.jsonl
  const jsonlPath = path.resolve(process.cwd(), 'pilot_pack', 'ndr_events.jsonl');
  if (!fs.existsSync(jsonlPath)) {
    console.warn('pilot_pack/ndr_events.jsonl not found, skipping shipment seed.');
    return;
  }

  const rl = readline.createInterface({
    input: fs.createReadStream(jsonlPath),
    crlfDelay: Infinity,
  });

  const brands = new Set<string>();
  const shipmentRows: Array<{
    awb: string;
    orderId: string;
    brand: string;
    customerName: string;
    customerPhone: string;
    preferredLanguage: string | null;
    addressLine1: string;
    addressCity: string;
    pincode: string;
    paymentMode: string;
    codAmount: number;
    tmsStatus: string;
    resolutionStatus: string;
  }> = [];
  const rawEvents: Array<{
    ndr_id: string;
    awb: string;
    reason_code: string;
    courier_remark?: string;
    attempt_no?: number;
    attempted_at: string;
    [key: string]: unknown;
  }> = [];
  const seenAwbs = new Set<string>();

  for await (const line of rl) {
    if (!line.trim()) continue;
    const raw = JSON.parse(line);
    const brandName = raw.brand || 'Default Brand';
    brands.add(brandName);
    rawEvents.push(raw);

    if (!seenAwbs.has(raw.awb)) {
      seenAwbs.add(raw.awb);
      shipmentRows.push({
        awb: raw.awb,
        orderId: `ORD-${raw.awb.slice(-6)}`,
        brand: brandName,
        customerName: raw.customer?.name || 'Customer',
        customerPhone: raw.customer?.phone || '0000000000',
        preferredLanguage: raw.customer?.preferred_language || null,
        addressLine1: raw.address?.line1 || '',
        addressCity: raw.address?.city || '',
        pincode: raw.address?.pincode || '000000',
        paymentMode: raw.payment_mode || 'COD',
        codAmount: Number(raw.cod_amount || 0),
        tmsStatus: 'NDR_OPEN',
        resolutionStatus: 'PENDING',
      });
    }
  }

  // Bulk insert shipments (1 query instead of 2000)
  await prisma.shipment.createMany({
    data: shipmentRows,
    skipDuplicates: true,
  });

  // Fetch shipment IDs once
  const existingShipments = await prisma.shipment.findMany({
    select: { id: true, awb: true },
  });
  const shipmentIdByAwb = new Map(existingShipments.map((s) => [s.awb, s.id]));

  // Bulk insert NDR events (1 query instead of 2000)
  const ndrRows = rawEvents
    .map((raw) => {
      const shipmentId = shipmentIdByAwb.get(raw.awb);
      if (!shipmentId) return null;
      return {
        ndrId: raw.ndr_id,
        shipmentId,
        reasonCode: raw.reason_code,
        courierRemark: raw.courier_remark || '',
        attemptNo: Number(raw.attempt_no || 1),
        attemptedAt: new Date(raw.attempted_at),
        status: 'open',
        rawPayload: raw as object,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  await prisma.ndrEvent.createMany({
    data: ndrRows,
    skipDuplicates: true,
  });

  // Bulk insert brand configs (1 query)
  await prisma.brandConfig.createMany({
    data: Array.from(brands).map((brandName) => ({
      brandName,
      agentTone: 'polite_helpful',
      supportedLanguages: ['en', 'hi', 'hinglish', 'ta'],
      allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out'],
      reminderDelayMins: Number(process.env.REMINDER_DELAY_MINUTES || 30),
      rtoCostInr: Number(process.env.RTO_COST_INR || 175),
    })),
    skipDuplicates: true,
  });

  console.log(`Seeded ${ndrRows.length} NDR events across ${brands.size} brands.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
