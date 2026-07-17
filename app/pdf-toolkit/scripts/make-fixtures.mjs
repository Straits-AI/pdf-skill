#!/usr/bin/env node
/**
 * Generate test fixtures with pdf-lib: a 12-page report, an AcroForm
 * application, an image-only "scanned" document, a letterhead, a template
 * base PDF + template JSON, and sample data files.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';

const FIX = new URL('../fixtures/', import.meta.url).pathname;
await mkdir(FIX, { recursive: true });

const A4 = { width: 595.28, height: 841.89 };

// --- report.pdf: 12 text pages -------------------------------------------
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 1; i <= 12; i++) {
    const page = doc.addPage([A4.width, A4.height]);
    page.drawText(`Quarterly Report — Section ${i}`, { x: 50, y: 780, size: 20, font: bold });
    for (let line = 0; line < 30; line++) {
      page.drawText(
        `Page ${i}, line ${line + 1}: revenue figures, analysis notes, and narrative content for extraction tests.`,
        { x: 50, y: 740 - line * 22, size: 10, font },
      );
    }
  }
  doc.setTitle('Quarterly Report');
  doc.setAuthor('Whyme Labs');
  await writeFile(`${FIX}report.pdf`, await doc.save());
}

// --- application.pdf: AcroForm -------------------------------------------
{
  const doc = await PDFDocument.create();
  const page = doc.addPage([A4.width, A4.height]);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawText('Membership Application', { x: 50, y: 790, size: 22, font });
  const form = doc.getForm();

  const addLabel = (text, y) => page.drawText(text, { x: 50, y, size: 10, font });

  addLabel('Full name', 730);
  const name = form.createTextField('applicant_name');
  name.addToPage(page, { x: 160, y: 722, width: 260, height: 20 });

  addLabel('Email', 700);
  const email = form.createTextField('email');
  email.addToPage(page, { x: 160, y: 692, width: 260, height: 20 });

  addLabel('Birth date', 670);
  const dob = form.createTextField('birth_date');
  dob.addToPage(page, { x: 160, y: 662, width: 120, height: 20 });

  addLabel('Membership type', 640);
  const plan = form.createDropdown('membership_type');
  plan.addOptions(['Standard', 'Premium', 'Enterprise']);
  plan.addToPage(page, { x: 160, y: 632, width: 160, height: 20 });

  const newsletter = form.createCheckBox('newsletter');
  newsletter.addToPage(page, { x: 160, y: 600, width: 16, height: 16 });
  addLabel('Subscribe to newsletter', 603);

  addLabel('Gender', 570);
  const gender = form.createRadioGroup('gender');
  gender.addOptionToPage('female', page, { x: 160, y: 562, width: 16, height: 16 });
  addLabel('Female', 565);
  gender.addOptionToPage('male', page, { x: 220, y: 562, width: 16, height: 16 });
  addLabel('Male', 565);

  await writeFile(`${FIX}application.pdf`, await doc.save());
}

// --- scanned.pdf: image-only pages ---------------------------------------
{
  const doc = await PDFDocument.create();
  for (let i = 1; i <= 2; i++) {
    const page = doc.addPage([A4.width, A4.height]);
    const png = await QRCode.toBuffer(`SCANNED PAGE ${i} — no text layer here`, { width: 800, margin: 2 });
    const img = await doc.embedPng(png);
    page.drawImage(img, { x: 30, y: 200, width: A4.width - 60, height: A4.width - 60 });
  }
  await writeFile(`${FIX}scanned.pdf`, await doc.save());
}

// --- letterhead.pdf -------------------------------------------------------
{
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  for (let i = 1; i <= 3; i++) {
    const page = doc.addPage([A4.width, A4.height]);
    page.drawText('WHYME LABS', { x: 50, y: 800, size: 16, font: bold, color: rgb(0, 0, 0.5) });
    page.drawText(`Letter page ${i}: proposal narrative, terms, and signature blocks.`, {
      x: 50,
      y: 700,
      size: 12,
      font,
    });
  }
  await writeFile(`${FIX}letterhead.pdf`, await doc.save());
}

// --- invoice template base + JSON ----------------------------------------
{
  const doc = await PDFDocument.create();
  const page = doc.addPage([A4.width, A4.height]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('INVOICE', { x: 50, y: 780, size: 28, font: bold });
  page.drawText('Bill to:', { x: 50, y: 700, size: 11, font });
  page.drawText('Invoice no:', { x: 50, y: 660, size: 11, font });
  page.drawText('Date:', { x: 50, y: 640, size: 11, font });
  page.drawText('Amount due:', { x: 50, y: 600, size: 11, font });
  await writeFile(`${FIX}invoice-base.pdf`, await doc.save());

  const template = {
    templateId: 'invoice-v1',
    basePdf: 'invoice-base.pdf',
    description: 'Simple invoice overlay template (mm, top-left origin)',
    fields: [
      { name: 'customer_name', type: 'text', page: 1, x: 35, y: 47, width: 90, height: 6, fontSize: 12 },
      { name: 'invoice_no', type: 'text', page: 1, x: 42, y: 61, width: 50, height: 6, fontSize: 11 },
      { name: 'invoice_date', type: 'date', page: 1, x: 30, y: 68, width: 40, height: 6, fontSize: 11, dateFormat: 'YYYY-MM-DD' },
      { name: 'amount', type: 'text', page: 1, x: 42, y: 81, width: 50, height: 6, fontSize: 14, font: 'helvetica-bold', color: '#b71c1c' },
      { name: 'reference_qr', type: 'qr', page: 1, x: 160, y: 20, size: 30 },
    ],
  };
  await writeFile(`${FIX}invoice-template.json`, JSON.stringify(template, null, 2));
}

// --- sample data ----------------------------------------------------------
await writeFile(
  `${FIX}applicant.json`,
  JSON.stringify(
    {
      applicant_name: 'Soh Wei Meng',
      email: 'weimeng@whyme.example',
      birth_date: '1990-04-17',
      membership_type: 'Premium',
      newsletter: true,
      gender: 'male',
      unknown_key: 'should be reported as unmatched',
    },
    null,
    2,
  ),
);

await writeFile(
  `${FIX}invoice-data.json`,
  JSON.stringify(
    { customer_name: 'Acme Corporation', invoice_no: 'INV-2026-0042', invoice_date: '2026-07-16', amount: 'RM 12,450.00', reference_qr: 'https://pay.example/INV-2026-0042' },
    null,
    2,
  ),
);

await writeFile(
  `${FIX}participants.csv`,
  ['name,invoice_no,invoice_date,amount,reference_qr,customer_name',
   'Acme Corporation,INV-001,2026-07-01,RM 1,000.00,https://pay.example/INV-001,Acme Corporation',
   'Globex Sdn Bhd,INV-002,2026-07-02,RM 2,500.00,https://pay.example/INV-002,Globex Sdn Bhd',
   'Initech LLC,INV-003,2026-07-03,RM 3,750.00,https://pay.example/INV-003,Initech LLC',
  ].join('\n'),
);

console.log('Fixtures written to', FIX);
