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
  let seeded = 0;

  for await (const line of rl) {
    if (!line.trim()) continue;
    const raw = JSON.parse(line);
    brands.add(raw.brand || 'Default Brand');

    const shipment = await prisma.shipment.upsert({
      where: { awb: raw.awb },
      update: {},
      create: {
        awb: raw.awb,
        orderId: `ORD-${raw.awb.slice(-6)}`,
        brand: raw.brand || 'Default Brand',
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
      },
    });

    await prisma.ndrEvent.upsert({
      where: { ndrId: raw.ndr_id },
      update: {},
      create: {
        ndrId: raw.ndr_id,
        shipmentId: shipment.id,
        reasonCode: raw.reason_code,
        courierRemark: raw.courier_remark || '',
        attemptNo: Number(raw.attempt_no || 1),
        attemptedAt: new Date(raw.attempted_at),
        status: 'open',
        rawPayload: raw,
      },
    });

    seeded++;
  }

  for (const brandName of brands) {
    await prisma.brandConfig.upsert({
      where: { brandName },
      update: {},
      create: {
        brandName,
        agentTone: 'polite_helpful',
        supportedLanguages: ['en', 'hi', 'hinglish', 'ta'],
        allowedActions: ['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out'],
        reminderDelayMins: Number(process.env.REMINDER_DELAY_MINUTES || 30),
        rtoCostInr: Number(process.env.RTO_COST_INR || 175),
      },
    });
  }

  console.log(`Seeded ${seeded} NDR events across ${brands.size} brands.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
