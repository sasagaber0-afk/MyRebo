#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const QA_WORKSPACE =
  process.env.SLIDEFLOW_QA_WORKSPACE ||
  path.join(os.homedir(), 'Downloads', 'SlideFlow_QA_Workspace');
const FIXTURES_DIR = path.join(QA_WORKSPACE, 'fixtures_product');
fs.mkdirSync(FIXTURES_DIR, { recursive: true });

function resolveFfmpegBinary() {
  const candidates = [
    process.env.FFMPEG_PATH,
    path.join(os.homedir(), '.local', 'bin', 'ffmpeg'),
    'ffmpeg',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['-version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // try next candidate
    }
  }
  throw new Error('ffmpeg binary not found in PATH or ~/.local/bin/ffmpeg');
}

async function generateMultipageArabicMedicalPdf(outPath) {
  const electronPath = require('electron');
  const tmpHelper = path.join(os.tmpdir(), `sf_pdf_helper_${process.pid}_${Date.now()}.cjs`);
  const html = `<!doctype html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="utf-8" />
  <style>
    body { font-family: sans-serif; color: #0f172a; margin: 36px; line-height: 1.6; }
    .page { page-break-after: always; }
    .page:last-child { page-break-after: auto; }
    h1 { font-size: 24px; color: #0369a1; margin-bottom: 12px; }
    h2 { font-size: 18px; color: #1e293b; }
    .box { border: 2px solid #0284c7; background: #f0f9ff; padding: 14px; border-radius: 8px; margin-top: 12px; }
    .ltr { direction: ltr; unicode-bidi: isolate; font-family: Helvetica, Arial, sans-serif; }
  </style>
</head>
<body>
  <div class="page">
    <h1><span class="ltr">SlideFlow Medical Case</span> — تشخيص الصدر</h1>
    <p>تقرير فحص الصدر بالأشعة المقطعية: توجد عقدة رئوية صغيرة مستقرة.</p>
    <div class="box">
      <p>الكلمات المفتاحية: تشخيص الصدر — فحص الرئة — <span class="ltr">CT Chest Nodule</span></p>
      <p>القياس السريري: قطر العقدة 8.4 ملم بدون ارتشاح بلوري.</p>
    </div>
  </div>
  <div class="page">
    <h1>التشريح السريري — <span class="ltr">Clinical Anatomy</span></h1>
    <p>الفص العلوي الأيمن (<span class="ltr">Right Upper Lobe</span>): تهوية طبيعية ومسالك هوائية مفتوحة.</p>
    <div class="box">
      <p>الشجرة الشعبية الرئيسية سليمة مع وضوح الأوعية الدموية الرئوية.</p>
    </div>
  </div>
  <div class="page">
    <h1>تقرير متابعة المريض — <span class="ltr">Stable Follow-up</span></h1>
    <p>التوصية: مقارنة الفحص بعد ستة أشهر مع الحفاظ على معايرة القياس.</p>
    <div class="box">
      <p>حالة التدريس: ملف معتمد للمراجعة السريرية والبحث النصي.</p>
    </div>
  </div>
</body>
</html>`;

  const helperCode = `
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false, width: 800, height: 1000 });
    await win.loadURL('data:text/html;charset=utf-8,' + ${JSON.stringify(encodeURIComponent(html))});
    const pdfBuf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
    fs.writeFileSync(${JSON.stringify(outPath)}, pdfBuf);
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
`;
  fs.writeFileSync(tmpHelper, helperCode, 'utf8');
  try {
    execFileSync(electronPath, [tmpHelper], { stdio: 'inherit', timeout: 30000 });
  } finally {
    fs.rmSync(tmpHelper, { force: true });
  }
}

async function generateLarge60PagePdf(outPath) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 1; i <= 60; i += 1) {
    const page = doc.addPage([612, 792]);
    page.drawRectangle({
      x: 36,
      y: 700,
      width: 540,
      height: 54,
      color: rgb(0.06, 0.14, 0.24),
    });
    page.drawText(`SlideFlow Benchmark Page ${String(i).padStart(2, '0')} / 60`, {
      x: 52,
      y: 720,
      size: 18,
      font: bold,
      color: rgb(0.95, 0.98, 1),
    });
    page.drawText(`Case Series Slice #${i} — Thoracic Radiology QA Stress Fixture`, {
      x: 44,
      y: 650,
      size: 13,
      font,
      color: rgb(0.1, 0.15, 0.2),
    });
    page.drawRectangle({
      x: 44,
      y: 420,
      width: 240,
      height: 180,
      borderColor: rgb(0.05, 0.45, 0.72),
      borderWidth: 2,
      color: rgb(0.94, 0.97, 1),
    });
    page.drawText(`Marker_${i}: calibration=${(0.35 + i * 0.002).toFixed(3)} mm/px`, {
      x: 56,
      y: 500,
      size: 11,
      font,
      color: rgb(0.05, 0.3, 0.55),
    });
  }
  const bytes = await doc.save();
  fs.writeFileSync(outPath, Buffer.from(bytes));
}

function generateCorruptTruncatedPdf(outPath) {
  const header = Buffer.from(
    '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\n',
    'utf8'
  );
  const junk = crypto.randomBytes(64);
  fs.writeFileSync(outPath, Buffer.concat([header, junk]));
}

function generateTestAudioToneWav(outPath) {
  const sampleRate = 22050;
  const durationSec = 2.5;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataBytes = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const freq = t < 1.25 ? 440 : 660;
    const envelope = Math.min(1, t / 0.03) * Math.min(1, (durationSec - t) / 0.05);
    const sample = Math.round(Math.sin(2 * Math.PI * freq * t) * 14000 * envelope);
    buffer.writeInt16LE(sample, 44 + i * 2);
  }
  fs.writeFileSync(outPath, buffer);
}

function generateTestVideoClipMp4(outPath) {
  const ffmpeg = resolveFfmpegBinary();
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=24:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:sample_rate=44100:duration=3',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-crf',
      '26',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { stdio: 'pipe', timeout: 30000 }
  );
}

function generateInvalidCorruptMp4(outPath) {
  // Valid ftyp header prefix followed by corrupt truncated moov/mdat payload
  const ftyp = Buffer.from([
    0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x00, 0x20, 0x6d, 0x6f, 0x6f, 0x76,
  ]);
  const bad = Buffer.from('CORRUPT_MP4_ATOM_PAYLOAD_TRUNCATED', 'utf8');
  fs.writeFileSync(outPath, Buffer.concat([ftyp, bad]));
}

function escapeXml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildSlideXml({ idOffset, title, bodyLines, shapeColor = '0369A1', rtl = false }) {
  const paras = [
    `<a:p><a:pPr algn="${rtl ? 'r' : 'l'}"${rtl ? ' rtl="1"' : ''}/><a:r><a:rPr lang="${rtl ? 'ar-EG' : 'en-US'}" sz="2800" b="1"/><a:t>${escapeXml(title)}</a:t></a:r></a:p>`,
    ...bodyLines.map(
      (line) =>
        `<a:p><a:pPr algn="${rtl ? 'r' : 'l'}"${rtl ? ' rtl="1"' : ''}/><a:r><a:rPr lang="${rtl ? 'ar-EG' : 'en-US'}" sz="1800"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`
    ),
  ].join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg>
      <p:bgPr>
        <a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill>
        <a:effectLst/>
      </p:bgPr>
    </p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="${idOffset + 1}" name="TitleBox"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="457200"/><a:ext cx="10820400" cy="3657600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paras}</p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="${idOffset + 2}" name="AccentBadge"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="4572000"/><a:ext cx="3657600" cy="1143000"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${shapeColor}"/></a:solidFill></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1600" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>SlideFlow Medical Marker</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function buildNotesXml(noteText) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="NotesBody"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ar-EG" sz="1200"/><a:t>${escapeXml(noteText)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`;
}

async function generateArabicMedicalDeckPptx(outPath) {
  const zip = new JSZip();

  const slidesSpec = [
    {
      title: 'تشخيص الصدر — CT Chest Case Study',
      bodyLines: [
        'فحص الأشعة المقطعية للصدر — Right Upper Lobe Nodule',
        'العمر: 54 عاماً — متابعة سريرية دورية',
      ],
      notes: 'Speaker Note 1: ملاحظات المحاضر — ابدأ بشرح الفص العلوي الأيمن',
      shapeColor: '0369A1',
      rtl: true,
    },
    {
      title: 'التشريح السريري — Anatomical Landmarks',
      bodyLines: [
        'المقارنة بين الفحص الأساسي وفحص المتابعة',
        'قياس الزاوية القريبة والقطر بوحدة المليمتر',
      ],
      notes: 'Speaker Note 2: استخدم أداة المقارنة 1x2 مع قفل العمق',
      shapeColor: '0F766E',
      rtl: true,
    },
    {
      title: 'المحور القلبي — Cardiac Axis & Mediastinum',
      bodyLines: [
        'نسبة الصدر والقلب طبيعية — Cardiothoracic Ratio < 0.50',
        'تقييم العقد اللمفاوية المنصفية',
      ],
      notes: 'Speaker Note 3: تفعيل علامة Quiz Pin للمتدربين',
      shapeColor: '7C3AED',
      rtl: true,
    },
    {
      title: 'Teaching Summary & Interactive Assessment',
      bodyLines: [
        'الخلاصة التعليمية وتقييم الحضور المباشر',
        'ملف متوافق للتحرير والتصدير إلى PPTX و PDF',
      ],
      notes: 'Speaker Note 4: مراجعة النتائج قبل الحفظ',
      shapeColor: 'B45309',
      rtl: false,
    },
  ];

  const overrideTypes = slidesSpec
    .map(
      (_, idx) =>
        `  <Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>\n  <Override PartName="/ppt/notesSlides/notesSlide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
    )
    .join('\n');

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
${overrideTypes}
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
  );

  const sldIds = slidesSpec
    .map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 2}"/>`)
    .join('');

  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${sldIds}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`
  );

  const presRels = slidesSpec
    .map(
      (_, idx) =>
        `  <Relationship Id="rId${idx + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`
    )
    .join('\n');

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
${presRels}
  <Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/theme/theme1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="SlideFlow QA Theme">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:srgbClr val="0F172A"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="334155"/></a:dk2><a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="0369A1"/></a:accent1><a:accent2><a:srgbClr val="0F766E"/></a:accent2>
      <a:accent3><a:srgbClr val="7C3AED"/></a:accent3><a:accent4><a:srgbClr val="B45309"/></a:accent4>
      <a:accent5><a:srgbClr val="0284C7"/></a:accent5><a:accent6><a:srgbClr val="10B981"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`
  );

  zip.file(
    'ppt/slideMasters/slideMaster1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`
  );

  zip.file(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
  );

  zip.file(
    'ppt/slideLayouts/slideLayout1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`
  );

  slidesSpec.forEach((spec, idx) => {
    const n = idx + 1;
    zip.file(`ppt/slides/slide${n}.xml`, buildSlideXml({ idOffset: n * 10, ...spec }));
    zip.file(
      `ppt/slides/_rels/slide${n}.xml.rels`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>
</Relationships>`
    );
    zip.file(`ppt/notesSlides/notesSlide${n}.xml`, buildNotesXml(spec.notes));
    zip.file(
      `ppt/notesSlides/_rels/notesSlide${n}.xml.rels`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${n}.xml"/>
</Relationships>`
    );
  });

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.writeFileSync(outPath, outBuf);
}

function generateSampleSessionV1(outPath) {
  const session = {
    schemaVersion: 1,
    kind: 'slideflow-teaching-session',
    savedAt: 1733690000000,
    document: {
      docId: 'arabic_medical_deck_qa',
      title: 'arabic_medical_deck',
      sourceFormat: 'pptx',
      fileName: 'arabic_medical_deck.pptx',
      slideCount: 4,
      slideIds: ['slide_1', 'slide_2', 'slide_3', 'slide_4'],
    },
    activeSlideIndex: 1,
    bookmarks: ['slide_2'],
    cameraBookmarks: {
      slide_1: [
        {
          slot: 1,
          label: 'Apical Window',
          viewport: { centerSlideX: 480, centerSlideY: 270, relativeZoom: 2.0 },
          filter: { brightness: 1.1, contrast: 1.4, invert: false, grayscale: false },
        },
      ],
    },
    mmPerPt: 0.42,
    calibrationsBySlide: {
      slide_1: 0.42,
      slide_2: 0.38,
    },
    teachingCase: {
      title: 'CT Chest — فحص الصدر',
      clinicalHistory: '54yo asymptomatic screening nodule follow-up',
      keyFindings: '8.4 mm RUL subsolid nodule, stable over 6 months',
      teachingPearls: 'Use Z-Lock split comparison with prior study',
      differential: ['Benign granuloma', 'Minimally invasive adenocarcinoma'],
      updatedAt: 1733690000000,
    },
    radiologyFilter: {
      brightness: 1.08,
      contrast: 1.35,
      invert: false,
      grayscale: false,
    },
    splitCompare: {
      active: false,
      compareSlideIndex: 0,
      linkZoomPan: true,
    },
    whiteboard: {
      active: false,
      theme: 'light',
      showGrid: false,
    },
    annotationsVisible: true,
    activeLayerId: 'teaching-notes',
    layers: [
      { id: 'anatomy', name: 'Anatomy', visible: true, locked: false },
      { id: 'pathology', name: 'Pathology', visible: true, locked: false },
      { id: 'teaching-notes', name: 'Teaching Notes', visible: true, locked: false },
      { id: 'quiz-answers', name: 'Quiz Answers', visible: true, locked: false },
      { id: 'live-ink', name: 'Live Ink', visible: true, locked: false },
    ],
    annotationsBySlide: {
      slide_1: [
        {
          id: 'sess_ann_anatomy',
          slideId: 'slide_1',
          layerId: 'anatomy',
          author: 'operator',
          kind: 'arrow',
          color: '#38BDF8',
          thickness: 3,
          opacity: 1,
          temporary: false,
          points: [
            { x: 180, y: 160 },
            { x: 320, y: 220 },
          ],
          createdAt: 1733690001000,
        },
        {
          id: 'sess_ann_note_ar',
          slideId: 'slide_1',
          layerId: 'teaching-notes',
          author: 'operator',
          kind: 'text',
          color: '#F59E0B',
          thickness: 3,
          opacity: 0.95,
          temporary: false,
          points: [{ x: 220, y: 110 }],
          text: 'التشريح السريري — Left apex nodule',
          createdAt: 1733690002000,
        },
        {
          id: 'sess_ann_quiz_pin',
          slideId: 'slide_1',
          layerId: 'quiz-answers',
          author: 'operator',
          kind: 'pin',
          color: '#10B981',
          thickness: 3,
          opacity: 1,
          temporary: false,
          points: [{ x: 420, y: 260 }],
          text: 'Right Upper Lobe',
          pinNumber: 1,
          revealed: false,
          createdAt: 1733690003000,
        },
      ],
      __whiteboard__: [
        {
          id: 'sess_wb_1',
          slideId: '__whiteboard__',
          layerId: 'live-ink',
          author: 'board',
          kind: 'pen',
          color: '#A855F7',
          thickness: 4,
          opacity: 1,
          temporary: false,
          points: [
            { x: 40, y: 40 },
            { x: 140, y: 95 },
          ],
          createdAt: 1733690004000,
        },
      ],
    },
  };
  fs.writeFileSync(outPath, JSON.stringify(session, null, 2), 'utf8');
}

function generateCorruptSession(outPath) {
  fs.writeFileSync(
    outPath,
    '{"schemaVersion":1,"kind":"slideflow-teaching-session","document":{"docId":"broken"',
    'utf8'
  );
}

async function main() {
  const targets = {
    multipage_arabic_medical: path.join(FIXTURES_DIR, 'multipage_arabic_medical.pdf'),
    large_60page: path.join(FIXTURES_DIR, 'large_60page.pdf'),
    corrupt_truncated: path.join(FIXTURES_DIR, 'corrupt_truncated.pdf'),
    test_audio_tone: path.join(FIXTURES_DIR, 'test_audio_tone.wav'),
    test_video_clip: path.join(FIXTURES_DIR, 'test_video_clip.mp4'),
    invalid_corrupt_mp4: path.join(FIXTURES_DIR, 'invalid_corrupt.mp4'),
    arabic_medical_deck: path.join(FIXTURES_DIR, 'arabic_medical_deck.pptx'),
    sample_session_v1: path.join(FIXTURES_DIR, 'sample_session_v1.sfsession'),
    corrupt_session: path.join(FIXTURES_DIR, 'corrupt_session.sfsession'),
  };

  await generateMultipageArabicMedicalPdf(targets.multipage_arabic_medical);
  await generateLarge60PagePdf(targets.large_60page);
  generateCorruptTruncatedPdf(targets.corrupt_truncated);
  generateTestAudioToneWav(targets.test_audio_tone);
  generateTestVideoClipMp4(targets.test_video_clip);
  generateInvalidCorruptMp4(targets.invalid_corrupt_mp4);
  await generateArabicMedicalDeckPptx(targets.arabic_medical_deck);
  generateSampleSessionV1(targets.sample_session_v1);
  generateCorruptSession(targets.corrupt_session);

  const summary = {};
  for (const [key, filePath] of Object.entries(targets)) {
    const buf = fs.readFileSync(filePath);
    summary[key] = {
      fileName: path.basename(filePath),
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    };
  }
  const manifestPath = path.join(FIXTURES_DIR, 'fixtures_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ generatedAt: new Date().toISOString(), fixtures: summary }, null, 2));
  console.log(JSON.stringify({ fixturesCount: Object.keys(summary).length, fixtures: summary }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
