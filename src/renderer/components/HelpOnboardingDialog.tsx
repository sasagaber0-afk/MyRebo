import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Circle,
  Columns2,
  Compass,
  Download,
  FileText,
  Film,
  FolderUp,
  HelpCircle,
  Keyboard,
  Layers,
  Monitor,
  Play,
  PlayCircle,
  Search,
  Sparkles,
  Stethoscope,
  Trash2,
  X,
} from 'lucide-react';
import { getTourForHelpSection, type TourId } from '../onboarding/tourDefinitions';
import {
  clearAllCachedVideos,
  deleteCachedVideo,
  DEMO_VIDEO_CATALOG,
  listCachedVideoMeta,
  loadCachedVideoBlob,
  saveCachedVideo,
  type CachedVideoMeta,
  type DemoVideoSpec,
} from '../onboarding/demoVideoCatalog';

export type HelpSectionId =
  | 'onboarding'
  | 'documents'
  | 'navigation'
  | 'multipane'
  | 'annotations'
  | 'video'
  | 'dicom'
  | 'smartboard'
  | 'videos-roadmap';

interface HelpOnboardingDialogProps {
  open: boolean;
  initialSection?: HelpSectionId;
  onClose: () => void;
  onOpenShortcuts?: () => void;
  onStartTour?: (tourId: TourId) => void;
}

type HelpLang = 'en' | 'ar';

interface HelpCard {
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  badgeEn?: string;
  badgeAr?: string;
}

interface HelpSectionSpec {
  id: HelpSectionId;
  labelEn: string;
  labelAr: string;
  subtitleEn: string;
  subtitleAr: string;
  icon: React.ReactNode;
  cards: HelpCard[];
}

const ONBOARDING_STORAGE_KEY = 'slideflow.help.onboardingChecklist.v1';
const HELP_LANG_STORAGE_KEY = 'slideflow.help.lang.v1';

interface OnboardingTask {
  id: string;
  titleEn: string;
  titleAr: string;
  hintEn: string;
  hintAr: string;
  jumpSection: HelpSectionId;
}

const ONBOARDING_TASKS: OnboardingTask[] = [
  {
    id: 'open-content',
    titleEn: '1. Open a presentation, PDF, DICOM folder, or medical video',
    titleAr: '1. افتح عرض PPTX أو ملف PDF أو مجلد DICOM أو فيديو طبي',
    hintEn: 'Use File -> Open File / Open DICOM Series, or drag and drop directly onto the canvas.',
    hintAr: 'من قائمة File اختر Open File أو Open DICOM Series، أو اسحب الملف/المجلد وأفلته داخل مساحة العرض.',
    jumpSection: 'documents',
  },
  {
    id: 'zoom-pan',
    titleEn: '2. Practice smooth focal zoom & panning (10%–3600%)',
    titleAr: '2. جرّب التكبير والتصغير السلس والتحريك (10%–3600%)',
    hintEn: 'Scroll wheel or trackpad pinch zooms smoothly at your pointer; hold Space+Drag to pan.',
    hintAr: 'عجلة الماوس أو ضمّ الأصابع على التاتش باد للتكبير عند المؤشر، واضغط Space + السحب للتحريك.',
    jumpSection: 'navigation',
  },
  {
    id: 'multipane',
    titleEn: '3. Compare side-by-side in 1×2 Split or 2×2 Grid',
    titleAr: '3. جرّب المقارنة المتعددة في وضع 1×2 أو 2×2',
    hintEn: 'Click Split View, assign different studies/slides per pane, and toggle Sync Options when desired.',
    hintAr: 'اضغط Split View واختر ملفاً أو شريحة مستقلة لكل لوحة، وتحكم في الربط من قائمة Sync Options.',
    jumpSection: 'multipane',
  },
  {
    id: 'annotations',
    titleEn: '4. Draw on medical layers & test partial eraser',
    titleAr: '4. ارسم على الطبقات الطبية وجرّب الممحاة الجزئية',
    hintEn: 'Switch between Anatomy, Pathology, Teaching Notes, Quiz Answers, and Live Ink in the bottom dock.',
    hintAr: 'بدّل بين الطبقات الخمس (Anatomy / Pathology / Teaching Notes / Quiz Answers / Live Ink) في شريط الأدوات.',
    jumpSection: 'annotations',
  },
  {
    id: 'video-cine',
    titleEn: '5. Move/hide the video bar & scrub frames with gestures',
    titleAr: '5. حرّك أو أخفِ شريط الفيديو وتحكم في الإطارات بالإيماءات',
    hintEn: 'Drag the grip handle to relocate the bar, click Eye-Off to minimize it, or enable Gesture Scrub (↔).',
    hintAr: 'اسحب مقبض السحب لتحريك الشريط، أو اضغط إخفاء لتحويله لزر صغير، أو فعّل وضع السحب بالإيماءات (↔).',
    jumpSection: 'video',
  },
  {
    id: 'presenter-audience',
    titleEn: '6. Open Presenter Mode & Audience mirror display',
    titleAr: '6. جرّب وضع المحاضر Presenter ونافذة الجمهور Audience',
    hintEn: 'Switch to Presenter -> More -> Windowed Audience (or connect a projector/Smart Board via Display Manager).',
    hintAr: 'انتقل لوضع Presenter ثم More -> Windowed Audience أو اربط شاشة العرض/السبورة عبر Display Manager.',
    jumpSection: 'smartboard',
  },
];

const HELP_SECTIONS: HelpSectionSpec[] = [
  {
    id: 'onboarding',
    labelEn: 'Quick Start & Checklist',
    labelAr: 'البداية السريعة وقائمة التعلّم',
    subtitleEn: 'Step-by-step guided onboarding to master SlideFlow Studio in minutes.',
    subtitleAr: 'دليل تفاعلي خطوة بخطوة لتعلّم استخدام كل أساسيات البرنامج خلال دقائق.',
    icon: <Sparkles size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: 'Three Clinical Teaching Workflows',
        titleAr: 'ثلاثة أنماط للعرض الطبي والتدريس',
        badgeEn: 'Core Design',
        badgeAr: 'البنية الأساسية',
        bodyEn:
          'SlideFlow Studio adapts seamlessly to (A) Operator Controlled from a laptop while projecting cleanly, (B) Doctor Controlled directly from an interactive Smart Board, or (C) Shared Control across multiple displays with configurable priority in Display Manager.',
        bodyAr:
          'يدعم البرنامج: (أ) تحكم مشغّل من اللابتوب مع عرض نظيف للطلاب، (ب) تحكم مباشر للطبيب من السبورة الذكية دون العودة للّابتوب، (ج) تحكم مشترك بين اللابتوب والسبورة مع تحديد الأولوية من Display Manager.',
      },
      {
        titleEn: 'Workspace Modes (Top Bar)',
        titleAr: 'أوضاع مساحة العمل في الشريط العلوي',
        bodyEn:
          '• Reading: Clean viewing, zoom, annotations, DICOM W/L, and comparison.\n• Presenter: Dual-screen lecture cockpit with next-slide preview, timer, notes, and Freeze/Blackout Audience control.\n• Smart Board: Large touch-friendly toolbar, Reach Dock presets, and 5 Medical Touch modes.\n• Edit Mode: Full slide authoring (text boxes, shapes, images, video/audio insertion, alignment grid, and PPTX save).',
        bodyAr:
          '• Reading: للمعاينة، التكبير، التعليقات، الأشعة، والمقارنة.\n• Presenter: شاشة المحاضر مع الشريحة القادمة والمؤقت والملاحظات وتجميد/تعتيم شاشة الجمهور.\n• Smart Board: واجهة لمسية كبيرة بـ 5 أوضاع لمس طبية ومكان شريط قابل للتعديل.\n• Edit Mode: تحرير الشرائح وإدراج نصوص وصور وفيديو وحفظ PPTX.',
      },
    ],
  },
  {
    id: 'documents',
    labelEn: 'Documents, Export & Search',
    labelAr: 'المستندات والتصدير والبحث',
    subtitleEn: 'PowerPoint, PDF, Teaching Sessions (.sfsession), Arabic search & crash recovery.',
    subtitleAr: 'فتح PPTX وPDF، حفظ جلسات التدريس (.sfsession)، البحث العربي/الإنجليزي، والاسترجاع التلقائي.',
    icon: <FileText size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: 'Supported Files & Opening',
        titleAr: 'الصيغ المدعومة وطرق الفتح',
        bodyEn:
          'Open PPTX / PPSX / PPTM (full editing & round-trip save), legacy PPT (text/slide import with compatibility notice), PDF (vector zoom & clean lifecycle), DICOM (.dcm / .dicom / folders with DICOMDIR), and Videos/Audio (MP4, WebM, MOV, M4V, MP3, WAV, M4A, OGG) via File menu or drag-and-drop.',
        bodyAr:
          'يدعم البرنامج PPTX/PPSX/PPTM (فتح وتعديل وحفظ متكامل)، وملفات PPT القديمة (استخراج النصوص مع تنبيه)، وPDF عالي الدقة، وملفات ومجلدات DICOM، والفيديو والصوت بالسحب والإفلات أو من قائمة File.',
      },
      {
        titleEn: 'Teaching Sessions (.sfsession) & Auto Recovery',
        titleAr: 'جلسات التدريس (.sfsession) والحفظ الاحتياطي',
        bodyEn:
          'Save your annotations across all 5 layers, per-pane layout/viewports, calibrations, and Teaching Case notes into a portable .sfsession file (File -> Save Teaching Session). Autosave also protects open sessions automatically if the app closes unexpectedly.',
        bodyAr:
          'احفظ الشرح على الطبقات الخمس وتوزيع اللوحات والمعايرة وحالة التدريس في ملف .sfsession لإعادة فتحها على نفس المحاضرة لاحقاً، مع حفظ احتياطي تلقائي في الخلفية.',
      },
      {
        titleEn: 'Global Bilingual Search & Filtered Export',
        titleAr: 'البحث الشامل والتصدير مع الفلاتر',
        bodyEn:
          'Press Cmd/Ctrl+F to search Arabic and English text across slides, speaker notes, and annotations. Export -> PDF / PNG / JPEG lets you include active radiology filters, visible layers only, and pane annotations.',
        bodyAr:
          'اضغط Cmd/Ctrl+F للبحث في النصوص العربية والإنجليزية والملاحظات والتعليقات. وعند التصدير (PDF أو صور) يتم تضمين الطبقات الظاهرة وفلاتر الأشعة وتعليقات اللوحات تلقائياً.',
      },
    ],
  },
  {
    id: 'navigation',
    labelEn: 'Zoom, Pan & Navigation',
    labelAr: 'التكبير والتحريك والتنقل',
    subtitleEn: 'Smooth hardware-accelerated 10%–3600% zoom, focal pan & slide overview.',
    subtitleAr: 'تكبير سلس حتى 3600% عند موضع المؤشر، تحريك، وعلامات مرجعية للشرائح.',
    icon: <Compass size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: 'Focal Zoom (10%–3600%) & Smooth Panning',
        titleAr: 'التكبير البؤري السلس (10%–3600%) والتحريك',
        bodyEn:
          'Use mouse wheel or trackpad pinch anywhere on a slide, DICOM slice, or video to zoom smoothly around your cursor using GPU-composited transforms. Hold Space+Drag (or drag in Navigate/Pan mode) to pan freely; press F for Full Canvas.',
        bodyAr:
          'استخدم عجلة الماوس أو حركة الإصبعين على التاتش باد للتكبير بسلاسة حول مؤشر الماوس (حتى على الفيديو بتحريك فوري GPU-composited). اضغط Space + السحب للتحريك، وحرف F لوضع ملء اللوحة.',
      },
      {
        titleEn: 'Camera Bookmarks & Slide Browser',
        titleAr: 'علامات الزوم المرجعية ومتصفح الشرائح',
        bodyEn:
          'Save zoomed diagnostic regions as Camera Bookmarks from the bottom dock to jump right back during lecture Q&A. Press Shift+G to open the Full-Screen Slide Browser to reorder, hide, or mark favorite slides.',
        bodyAr:
          'احفظ مناطق زوم محددة كـ Camera Bookmarks للرجوع إليها بنقرة واحدة أثناء الشرح، واضغط Shift+G لفتح شبكة الشرائح الكاملة وإعادة الترتيب أو التفضيل.',
      },
    ],
  },
  {
    id: 'multipane',
    labelEn: 'Multi-Pane Comparison (1×2 / 2×2)',
    labelAr: 'التقسيم متعدد اللوحات (1×2 و2×2)',
    subtitleEn: 'Independent pan/zoom/annotations per pane or deliberate synchronized linking.',
    subtitleAr: 'تحكم مستقل تماماً لكل لوحة أو ربط مقصود للزوم والتعليقات والفيديو والأشعة.',
    icon: <Columns2 size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: '1×1, 1×2 Split & 2×2 Quad Grid',
        titleAr: 'تخطيط 1×1 و1×2 و2×2 الشبكي',
        bodyEn:
          'Click Split View -> choose 1×2 Split or 2×2 Grid. Each pane has its own document dropdown, slide selector, zoom/pan state, radiology W/L, and annotation scope. Hidden pane states are preserved when toggling back to 1×2 or 2×2.',
        bodyAr:
          'فعّل Split View واختر 1×2 أو 2×2 Grid. لكل لوحة قائمة لاختيار ملفها وشريحتها ومستوى الزوم والـ W/L وتعليقاتها بشكل مستقل، مع حفظ حالة اللوحات عند التبديل.',
      },
      {
        titleEn: 'Sync Options & Patient-Space Z-Lock',
        titleAr: 'خيارات الربط (Sync Options) وقفل Z-Lock',
        bodyEn:
          'Open Sync Options in the split header bar to deliberately enable/disable:\n• Link Zoom / Pan\n• Link Annotations (shares canonical ink across duplicate slices)\n• Link Video Playback (syncs Play/Seek/Step across video panes)\n• Link Radiology W/L\n• Z-Lock (Patient Space): matches nearest anatomical Z slice across multi-series CT/MR comparisons.',
        bodyAr:
          'افتح Sync Options أعلى لوحة التقسيم لتفعيل أو إيقاف الربط:\n• Link Zoom / Pan\n• Link Annotations (لتوحيد الرسم بين الشرائح المتشابهة)\n• Link Video Playback\n• Link Radiology W/L\n• Z-Lock لمطابقة الموقع التشريحي عبر سلاسل CT/MR.',
      },
    ],
  },
  {
    id: 'annotations',
    labelEn: 'Annotations, Layers & Eraser',
    labelAr: 'الرسم والطبقات الطبية والممحاة',
    subtitleEn: '5 persistent medical layers, partial erasing, quiz pins & isolated pane undo.',
    subtitleAr: '5 طبقات طبية، ممحاة جزئية، دبابيس الاختبار، وتراجع/إعادة مستقل لكل لوحة.',
    icon: <Layers size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: '22 Teaching & Clinical Drawing Tools',
        titleAr: '22 أداة للرسم والقياس والتدريس',
        bodyEn:
          'Use Pen, Highlighter, Arrow, Line, Rectangle, Circle, Text, Partial/Object Eraser, Anatomical Quiz Pins (click to hide/reveal answers or Reveal All), Before/After toggle, Whiteboard mode, Spotlight, Magnifier, and Laser Pointer.',
        bodyAr:
          'يشمل القلم، المظلّل، الأسهم، الأشكال، النصوص، الممحاة الجزئية والكلية، دبابيس الاختبار التفاعلية (إخفاء/إظهار الإجابات)، زر قبل/بعد، السبورة البيضاء، والليزر والعدسة المكبرة.',
      },
      {
        titleEn: '5 Layers, Locking & Per-Pane Undo Isolation',
        titleAr: 'الطبقات الخمس وعزل التراجع بين اللوحات',
        bodyEn:
          'Open Active Layer in the dock to draw on Anatomy, Pathology, Teaching Notes, Quiz Answers, or Live Ink, lock any layer against accidental edits, or hide/show layers individually. When Link Annotations is OFF, drawing, erasing, and Undo/Redo in one pane never leaks into peer panes.',
        bodyAr:
          'اختر الطبقة النشطة من شريط الأدوات ويمكنك قفل أو إخفاء أي طبقة. عندما يكون Link Annotations مغلقاً، تبقى الرسومات والممحاة والتراجع/الإعادة معزولة تماماً داخل كل لوحة.',
      },
    ],
  },
  {
    id: 'video',
    labelEn: 'Medical Video Cine & Gestures',
    labelAr: 'الفيديو الطبي والتحكم بالإيماءات',
    subtitleEn: 'Movable/hideable control bar, exact frame stepping, and touch/trackpad scrubbing.',
    subtitleAr: 'شريط فيديو متحرك وقابل للإخفاء، تقديم/تأخير بالإطارات، وإيماءات السحب واللمس.',
    icon: <Film size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: 'Freely Move, Hide & Restore the Video Bar',
        titleAr: 'تحريك شريط الفيديو بحرية وإخفاؤه وإظهاره',
        badgeEn: 'New',
        badgeAr: 'جديد',
        bodyEn:
          '• Move Anywhere: Drag the left grip handle (⋮⋮) to place the floating video control bar anywhere inside the pane (double-click the grip to reset bottom-center).\n• Hide / Show: Click the Eye-Off (Hide) icon on the right end of the bar to collapse it into a tiny "Controls" pill in the corner so 100% of your video stays unobstructed. Click "Controls" anytime to bring it back.',
        bodyAr:
          '• التحريك بحرية: اسحب مقبض السحب (⋮⋮) على يسار شريط الفيديو لتحريكه لأي مكان تريده داخل الشاشة (ونقرتان متتاليتان تعيدانه للمنتصف).\n• الإخفاء والإظهار: اضغط أيقونة العين (Hide) لإخفاء الشريط وتحويله لزر صغير "Controls" في الزاوية، واضغط عليه في أي وقت لإظهاره.',
      },
      {
        titleEn: 'How to Control Video Forward / Back Using Gestures',
        titleAr: 'كيفية تقديم وترجيع الفيديو بالـ Gestures',
        badgeEn: 'Step-by-Step',
        badgeAr: 'دليل الإيماءات',
        bodyEn:
          '1. Gesture Scrub Mode (↔ button on video bar): Click the ↔ icon in the video bar to turn Scrub Mode ON, then drag left/right anywhere on the video with your mouse, stylus, or finger to step frames smoothly.\n2. Trackpad 2-Finger Horizontal Swipe: At normal Fit zoom, swipe left or right with two fingers on your laptop trackpad to step frames forward/backward.\n3. Alt + Scroll (Option + Scroll on Mac): Hold Alt/Option and scroll up/down to step 1 frame at a time.\n4. Touch Screen / Smart Board: Enable Slice Scrub touch mode (Smart Board) to drag horizontally on video, or use customizable 2-finger touch swipes (Settings -> Gestures).\n5. Keyboard on Bar: Click the video bar once, then use ArrowLeft / ArrowRight (±1f), Shift+Arrow (±5f), or Space (Play/Pause).',
        bodyAr:
          '1. زر السحب المباشر (↔ على شريط الفيديو): فعّل أيقونة ↔ في الشريط، ثم اسحب بالماوس أو الإصبع يميناً ويساراً فوق الفيديو لتقديم وترجيع الإطارات مباشرة.\n2. التاتش باد بإصبعين (2-Finger Swipe): اسحب بإصبعين أفقياً يميناً ويساراً (عند وضع التكبير العادي Fit) لتحريك الفيديو إطاراً بإطار.\n3. Alt + عجلة الماوس (Option + Scroll على ماك): لتمرير الفيديو إطاراً واحداً بكل حركة.\n4. شاشة اللمس / السبورة الذكية: اختر وضع Slice Scrub في السبورة واسحب أفقياً، أو اسحب بإصبعين (الإعدادات من Settings -> Gestures).\n5. لوحة المفاتيح: اضغط على شريط الفيديو ثم استخدم الأسهم يمين/يسار (مع Shift للقفز 5 إطارات) وSpace للتشغيل/الإيقاف.',
      },
      {
        titleEn: 'CFR Frame Presets & Multi-Pane Video Linking',
        titleAr: 'معدلات الإطارات (FPS) وربط أكثر من فيديو',
        bodyEn:
          'Use -5f / -1f / +1f / +5f, Freeze Frame (Snowflake icon), Speed (0.25x–2x), Loop, and Mute. Browsers do not expose exact container CFR tags across all formats, so select the true FPS preset (23.976–60 fps) in the bottom-right selector of the bar when stepping clips. VFR recordings step by approximate time.',
        bodyAr:
          'استخدم -5f/-1f/+1f/+5f وزر Freeze لتجميد الإطار والسرعة (0.25x–2x). وبما أن المتصفح لا يقرأ معدل الإطارات الدقيق لكل ملف، يمكنك اختيار المعدل الفعلي (23.976–60 fps) من القائمة أسفل يمين الشريط.',
      },
    ],
  },
  {
    id: 'dicom',
    labelEn: 'DICOM, W/L, Measurements & MPR',
    labelAr: 'صور DICOM والقياسات والـ MPR ثلاثي الأبعاد',
    subtitleEn: 'Native 16-bit CT HU / MR SI pipeline, ROI statistics, Cobb angle & orthogonal MPR.',
    subtitleAr: 'معالجة 16-bit لصور CT/MR، أدوات القياس الطبي، إخفاء بيانات المريض، وإعادة البناء ثلاثي الأبعاد.',
    icon: <Stethoscope size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: 'Window / Level, Invert & PHI Anonymization',
        titleAr: 'ضبط الإضاءة/التباين (W/L) وحماية الخصوصية',
        bodyEn:
          'Right-click drag vertically/horizontally on any DICOM slice (or slide) to adjust Brightness/Window Level dynamically, or pick clinical presets (Soft, Lung, Bone, Brain, Liver, Med, Angio). Toggle Corner PHI Mask for teaching Privacy Mode or export scrubbed .dcm headers.',
        bodyAr:
          'اسحب بالزر الأيمن للماوس فوق الصورة لضبط W/L فورياً أو اختر من الإعدادات الجاهزة (Soft/Lung/Bone/Brain...)، وفعّل قناع الخصوصية PHI لإخفاء بيانات المريض أثناء المحاضرة.',
      },
      {
        titleEn: 'Clinical Tools & Orthogonal 3D MPR',
        titleAr: 'القياسات السريرية والـ MPR ثلاثي الأبعاد',
        bodyEn:
          'Measure Calibrated Ruler (auto-uses DICOM PixelSpacing or custom mm reference), 4-point Cobb Angle, and Ellipse/Polygon ROI (live mm²/cm² area and CT HU / MR SI mean/std/min/max). Click MPR 3D on compatible orthogonal stacks for synchronized Axial, Coronal, Sagittal planes + MIP/MinIP/Avg slabs.',
        bodyAr:
          'استخدم المسطرة المعايرة، وزاوية Cobb (4 نقاط)، ومناطق ROI البيضاوية والمضلعة بحساب المساحة وإحصائيات HU/SI، وافتح MPR 3D لعرض المقاطع الثلاثة المتزامنة وMIP/MinIP. (للاستخدام التعليمي فقط وليس للتشخيص السريري).',
      },
    ],
  },
  {
    id: 'smartboard',
    labelEn: 'Smart Board & Multi-Display',
    labelAr: 'السبورة الذكية وتعدد الشاشات',
    subtitleEn: 'Medical touch modes, Reach Dock, Presenter console & Audience mirroring.',
    subtitleAr: 'أوضاع اللمس الطبية، تخصيص شريط الوصول، وضع المحاضر، ومرايا شاشة الجمهور.',
    icon: <Monitor size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: '5 Medical Touch Modes & Palm/Stylus Policy',
        titleAr: 'أوضاع اللمس الخمسة وسياسة القلم وراحة اليد',
        bodyEn:
          'In Smart Board mode, switch smoothly between Navigate, Ink, W/L Drag, Slice Scrub, and Touch Lock (prevents accidental touches while lecturing). Choose Reach Dock placement (Bottom, Left, Right, Floating) and Palm/Stylus rules (Auto, Stylus Ink + Finger Pan, Strict Stylus).',
        bodyAr:
          'في وضع Smart Board بدّل بين Navigate وInk وW/L Drag وSlice Scrub وTouch Lock لمنع اللمس غير المقصود، وحدد مكان الشريط المناسب ليدك وسياسة القلم/راحة اليد.',
      },
      {
        titleEn: 'Presenter & Interactive vs. Passive Audience',
        titleAr: 'إدارة الشاشات وتحكم المحاضر والجمهور',
        bodyEn:
          'Configure Laptop + Smart Board + Projector roles in Display Manager. Mark the Smart Board display as Interactive (lets the doctor focus panes, draw, and scrub directly) while keeping the classroom Projector Passive (clean audience view with zero interactive dock clutter).',
        bodyAr:
          'اضبط الشاشات من Display Manager: اجعل السبورة الذكية تفاعلية (Interactive) ليتحكم الطبيب مباشرة من أمام الطلاب، وأبقِ البروجكتور عرضاً فقط (Passive) خالياً من أزرار التحكم.',
      },
    ],
  },
  {
    id: 'videos-roadmap',
    labelEn: 'Demo Videos & Interactive Tours',
    labelAr: 'فيديوهات الشرح والجولات التفاعلية',
    subtitleEn: 'On-demand cached demo video clips + instant Live Spotlight Tours with zero installer bloat.',
    subtitleAr: 'فيديوهات شرح محفوظة محلياً عند الطلب مع جولات تفاعلية حية داخل البرنامج دون زيادة حجم التثبيت.',
    icon: <PlayCircle size={15} aria-hidden="true" />,
    cards: [
      {
        titleEn: 'Zero-Overhead Architecture',
        titleAr: 'تصميم فائق الخفة بدون التأثير على سرعة البرنامج',
        badgeEn: 'Lazy & Cached',
        badgeAr: 'سريع وخفيف',
        bodyEn:
          'Spotlight Tours load lazily only when started (zero listeners or CPU cost otherwise). Demo video clips stay out of the installer bundle and are stored cleanly in your local offline IndexedDB cache on demand.',
        bodyAr:
          'تعمل الجولات التفاعلية عند الطلب فقط ولا تستهلك أي ذاكرة أو معالج أثناء المحاضرة، بينما تُحفظ مقاطع الفيديو التعليمية محلياً عند الحاجة بدون تضخيم حجم ملف التثبيت.',
      },
    ],
  },
];

export const HelpOnboardingDialog: React.FC<HelpOnboardingDialogProps> = ({
  open,
  initialSection = 'onboarding',
  onClose,
  onOpenShortcuts,
  onStartTour,
}) => {
  const [lang, setLang] = useState<HelpLang>(() => {
    try {
      const saved = window.localStorage.getItem(HELP_LANG_STORAGE_KEY);
      if (saved === 'ar' || saved === 'en') return saved;
    } catch {
      // ignore
    }
    return 'en';
  });
  const [activeSection, setActiveSection] = useState<HelpSectionId>(initialSection);
  const [query, setQuery] = useState('');
  const [completedTasks, setCompletedTasks] = useState<Record<string, boolean>>(() => {
    try {
      const raw = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed as Record<string, boolean>;
      }
    } catch {
      // ignore
    }
    return {};
  });
  const [cachedVideos, setCachedVideos] = useState<Record<string, CachedVideoMeta>>({});
  const [downloadingVideoId, setDownloadingVideoId] = useState<string | null>(null);
  const [videoNotice, setVideoNotice] = useState<string | null>(null);
  const [playingDemo, setPlayingDemo] = useState<{ spec: DemoVideoSpec; blobUrl: string } | null>(null);
  const playingBlobUrlRef = useRef<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUploadVideoIdRef = useRef<string | null>(null);

  const revokeActiveDemoUrl = () => {
    if (playingBlobUrlRef.current) {
      URL.revokeObjectURL(playingBlobUrlRef.current);
      playingBlobUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      revokeActiveDemoUrl();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      revokeActiveDemoUrl();
      setPlayingDemo(null);
      setVideoNotice(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || activeSection !== 'videos-roadmap') return;
    let cancelled = false;
    void listCachedVideoMeta().then((meta) => {
      if (!cancelled) setCachedVideos(meta);
    });
    return () => {
      cancelled = true;
    };
  }, [open, activeSection]);

  useEffect(() => {
    if (open) {
      setActiveSection(initialSection);
    }
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [open, onClose]);

  const toggleLanguage = (nextLang: HelpLang) => {
    setLang(nextLang);
    try {
      window.localStorage.setItem(HELP_LANG_STORAGE_KEY, nextLang);
    } catch {
      // ignore
    }
  };

  const toggleTask = (taskId: string) => {
    setCompletedTasks((prev) => {
      const next = { ...prev, [taskId]: !prev[taskId] };
      try {
        window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const resetProgress = () => {
    setCompletedTasks({});
    try {
      window.localStorage.removeItem(ONBOARDING_STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  const normalizedQuery = query.trim().toLowerCase();
  const filteredSections = useMemo(() => {
    if (!normalizedQuery) return HELP_SECTIONS;
    return HELP_SECTIONS.map((sec) => {
      const secMatch =
        sec.labelEn.toLowerCase().includes(normalizedQuery) ||
        sec.labelAr.toLowerCase().includes(normalizedQuery) ||
        sec.subtitleEn.toLowerCase().includes(normalizedQuery) ||
        sec.subtitleAr.toLowerCase().includes(normalizedQuery);
      const matchingCards = sec.cards.filter(
        (c) =>
          c.titleEn.toLowerCase().includes(normalizedQuery) ||
          c.titleAr.toLowerCase().includes(normalizedQuery) ||
          c.bodyEn.toLowerCase().includes(normalizedQuery) ||
          c.bodyAr.toLowerCase().includes(normalizedQuery)
      );
      if (secMatch) return sec;
      if (matchingCards.length > 0) return { ...sec, cards: matchingCards };
      return null;
    }).filter((x): x is HelpSectionSpec => Boolean(x));
  }, [normalizedQuery]);

  if (!open) return null;

  const isAr = lang === 'ar';
  const displayedSection =
    filteredSections.find((s) => s.id === activeSection) ?? filteredSections[0] ?? null;
  const completedCount = ONBOARDING_TASKS.filter((t) => Boolean(completedTasks[t.id])).length;
  const chapterTour = displayedSection ? getTourForHelpSection(displayedSection.id) : null;
  const cachedCount = Object.keys(cachedVideos).length;

  const handlePlayCachedVideo = async (spec: DemoVideoSpec) => {
    setVideoNotice(null);
    const blob = await loadCachedVideoBlob(spec.id);
    if (!blob) {
      setVideoNotice(isAr ? 'هذا المقطع غير محفوظ محلياً بعد.' : 'This demo clip is not cached locally yet.');
      return;
    }
    revokeActiveDemoUrl();
    const url = URL.createObjectURL(blob);
    playingBlobUrlRef.current = url;
    setPlayingDemo({ spec, blobUrl: url });
  };

  const handleDownloadDemoVideo = async (spec: DemoVideoSpec) => {
    setVideoNotice(null);
    if (!window.slideflow?.downloadOnboardingDemoVideo) {
      setVideoNotice(
        isAr
          ? 'التنزيل المباشر متاح داخل تطبيق سطح المكتب فقط.'
          : 'On-demand download is available in the desktop app.'
      );
      return;
    }
    setDownloadingVideoId(spec.id);
    try {
      const res = await window.slideflow.downloadOnboardingDemoVideo(spec.remoteUrl);
      if (!res.ok) {
        setVideoNotice(res.error);
        return;
      }
      const copy = new Uint8Array(res.bytes.byteLength);
      copy.set(res.bytes);
      const blob = new Blob([copy.buffer], { type: res.mimeType || 'video/webm' });
      const saved = await saveCachedVideo(spec.id, blob, spec.suggestedFileName);
      if (!saved.ok) {
        setVideoNotice(saved.error);
        return;
      }
      setCachedVideos((prev) => ({ ...prev, [spec.id]: saved.meta }));
      revokeActiveDemoUrl();
      const url = URL.createObjectURL(blob);
      playingBlobUrlRef.current = url;
      setPlayingDemo({ spec, blobUrl: url });
    } catch (err) {
      setVideoNotice(
        err instanceof Error
          ? err.message
          : isAr
          ? 'تعذّر تنزيل الفيديو، تأكد من الاتصال بالإنترنت.'
          : 'Failed to download demo clip. Check network connectivity.'
      );
    } finally {
      setDownloadingVideoId(null);
    }
  };

  const handleCacheUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = pendingUploadVideoIdRef.current;
    e.target.value = '';
    pendingUploadVideoIdRef.current = null;
    if (!file || !targetId) return;
    setVideoNotice(null);
    const res = await saveCachedVideo(targetId, file, file.name);
    if (!res.ok) {
      setVideoNotice(res.error);
      return;
    }
    setCachedVideos((prev) => ({ ...prev, [targetId]: res.meta }));
    const spec = DEMO_VIDEO_CATALOG.find((item) => item.id === targetId);
    if (spec) {
      revokeActiveDemoUrl();
      const url = URL.createObjectURL(file);
      playingBlobUrlRef.current = url;
      setPlayingDemo({ spec, blobUrl: url });
    }
  };

  const handleRemoveCachedVideo = async (videoId: string) => {
    await deleteCachedVideo(videoId);
    setCachedVideos((prev) => {
      const next = { ...prev };
      delete next[videoId];
      return next;
    });
    if (playingDemo?.spec.id === videoId) {
      revokeActiveDemoUrl();
      setPlayingDemo(null);
    }
  };

  const handleClearAllVideos = async () => {
    await clearAllCachedVideos();
    setCachedVideos({});
    revokeActiveDemoUrl();
    setPlayingDemo(null);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="SlideFlow Studio Help and Onboarding Center"
      data-testid="help-onboarding-dialog"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(2, 6, 23, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'grid',
        placeItems: 'center',
        padding: 20,
      }}
    >
      <div
        className="sf-dialog-card"
        dir={isAr ? 'rtl' : 'ltr'}
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          width: 'min(980px, 95vw)',
          height: 'min(680px, 88vh)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: 12,
          border: '1px solid var(--border-strong)',
          background: 'var(--bg-surface)',
          boxShadow: 'var(--shadow-lg)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 16px',
            borderBottom: '1px solid var(--border-hairline)',
            background: 'var(--bg-app)',
          }}
        >
          <BookOpen size={18} color="var(--accent-primary)" aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
              {isAr ? 'مركز المساعدة والتأهيل — SlideFlow Studio' : 'SlideFlow Studio — Help & Onboarding Center'}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              {isAr
                ? 'دليل كامل لكل ميزة: العرض، التكبير، التقسيم متعدد اللوحات، الفيديو الطبي، الـ DICOM، والسبورة الذكية'
                : 'Complete interactive guide covering Documents, Zoom, Multi-Pane, Medical Video Cine, DICOM, and Smart Board'}
            </div>
          </div>

          {/* Search Input */}
          <div style={{ position: 'relative', width: 220 }}>
            <Search
              size={13}
              aria-hidden="true"
              style={{
                position: 'absolute',
                [isAr ? 'right' : 'left']: 9,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-muted)',
                pointerEvents: 'none',
              }}
            />
            <input
              type="search"
              className="sf-input"
              aria-label={isAr ? 'ابحث في دليل المساعدة' : 'Search help topics'}
              placeholder={isAr ? 'ابحث عن ميزة أو إيماءة…' : 'Search features, gestures…'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{
                width: '100%',
                height: 30,
                fontSize: 12,
                [isAr ? 'paddingRight' : 'paddingLeft']: 28,
              }}
            />
          </div>

          {/* Language Toggle */}
          <div className="sf-segmented" role="group" aria-label="Help Language">
            <button
              type="button"
              className="sf-segmented-btn"
              aria-pressed={lang === 'en'}
              onClick={() => toggleLanguage('en')}
              style={{ fontSize: 11.5 }}
            >
              English
            </button>
            <button
              type="button"
              className="sf-segmented-btn"
              aria-pressed={lang === 'ar'}
              onClick={() => toggleLanguage('ar')}
              style={{ fontSize: 11.5 }}
            >
              عربي
            </button>
          </div>

          <button
            type="button"
            className="sf-btn sf-icon-btn"
            aria-label={isAr ? 'إغلاق المساعدة' : 'Close Help Center'}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          {/* Sidebar */}
          <nav
            aria-label="Help chapters"
            style={{
              width: 248,
              flexShrink: 0,
              borderInlineEnd: '1px solid var(--border-hairline)',
              padding: '10px 8px',
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              background: 'var(--bg-app)',
            }}
          >
            {filteredSections.map((sec) => {
              const isSelected = displayedSection?.id === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  className={`sf-btn ${isSelected ? 'sf-btn-primary' : ''}`}
                  aria-current={isSelected ? 'page' : undefined}
                  onClick={() => setActiveSection(sec.id)}
                  style={{
                    justifyContent: 'flex-start',
                    gap: 8,
                    padding: '8px 10px',
                    minHeight: 34,
                    fontSize: 12.5,
                    fontWeight: isSelected ? 600 : 500,
                    textAlign: isAr ? 'right' : 'left',
                  }}
                >
                  {sec.icon}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {isAr ? sec.labelAr : sec.labelEn}
                  </span>
                </button>
              );
            })}

            <div style={{ marginTop: 'auto', paddingTop: 10, borderTop: '1px solid var(--border-hairline)' }}>
              {onOpenShortcuts && (
                <button
                  type="button"
                  className="sf-btn"
                  onClick={() => {
                    onClose();
                    onOpenShortcuts();
                  }}
                  style={{
                    width: '100%',
                    justifyContent: 'flex-start',
                    gap: 8,
                    fontSize: 12,
                    padding: '7px 10px',
                  }}
                >
                  <Keyboard size={14} aria-hidden="true" />
                  <span>{isAr ? 'اختصارات الكيبورد والماوس' : 'Keyboard Shortcuts & Gestures'}</span>
                </button>
              )}
            </div>
          </nav>

          {/* Content Pane */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '18px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {!displayedSection ? (
              <div style={{ color: 'var(--text-secondary)', fontSize: 13, padding: 24, textAlign: 'center' }}>
                {isAr ? 'لا توجد نتائج مطابقة لبحثك.' : 'No matching help topics found.'}
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
                      {displayedSection.icon}
                      <span>{isAr ? displayedSection.labelAr : displayedSection.labelEn}</span>
                    </h2>
                    <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      {isAr ? displayedSection.subtitleAr : displayedSection.subtitleEn}
                    </p>
                  </div>
                  {chapterTour && onStartTour && (
                    <button
                      type="button"
                      className="sf-btn sf-btn-primary"
                      data-testid="start-chapter-tour-btn"
                      onClick={() => onStartTour(chapterTour.id)}
                      style={{ gap: 6, fontSize: 12, padding: '6px 12px', flexShrink: 0 }}
                    >
                      <Sparkles size={14} aria-hidden="true" />
                      <span>{isAr ? 'ابدأ الجولة التفاعلية لهذا الفصل' : 'Start Interactive Tour'}</span>
                    </button>
                  )}
                </div>

                {/* Hidden local clip file picker for on-demand demo video caching */}
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept=".webm,.mp4,.mov,.m4v,video/webm,video/mp4,video/quicktime"
                  style={{ display: 'none' }}
                  onChange={handleCacheUploadFile}
                />

                {/* On-Demand Cached Demo Videos Hub */}
                {displayedSection.id === 'videos-roadmap' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {playingDemo && (
                      <div
                        data-testid="demo-video-player-panel"
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          border: '1px solid var(--accent-primary)',
                          background: 'var(--bg-app)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                            {isAr ? playingDemo.spec.titleAr : playingDemo.spec.titleEn}
                          </div>
                          <button
                            type="button"
                            className="sf-btn sf-icon-btn"
                            aria-label={isAr ? 'إغلاق الفيديو' : 'Close Demo Video'}
                            onClick={() => {
                              revokeActiveDemoUrl();
                              setPlayingDemo(null);
                            }}
                          >
                            <X size={14} aria-hidden="true" />
                          </button>
                        </div>
                        <video
                          src={playingDemo.blobUrl}
                          controls
                          autoPlay
                          playsInline
                          style={{
                            width: '100%',
                            maxHeight: 280,
                            borderRadius: 8,
                            background: '#020617',
                          }}
                        />
                      </div>
                    )}

                    {videoNotice && (
                      <div
                        role="status"
                        style={{
                          padding: '8px 12px',
                          borderRadius: 8,
                          background: 'rgba(245, 158, 11, 0.14)',
                          border: '1px solid rgba(245, 158, 11, 0.35)',
                          color: 'var(--text-primary)',
                          fontSize: 12,
                        }}
                      >
                        {videoNotice}
                      </div>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                        {isAr
                          ? `كتالوج الشرح (${cachedCount} / ${DEMO_VIDEO_CATALOG.length} مقاطع محفوظة أوفلاين)`
                          : `Training Catalog (${cachedCount} / ${DEMO_VIDEO_CATALOG.length} clips cached offline)`}
                      </div>
                      {cachedCount > 0 && (
                        <button
                          type="button"
                          className="sf-btn"
                          style={{ fontSize: 11, minHeight: 26, gap: 5 }}
                          onClick={handleClearAllVideos}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          <span>{isAr ? 'مسح كل الفيديوهات المحفوظة' : 'Clear All Cached Clips'}</span>
                        </button>
                      )}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 10 }}>
                      {DEMO_VIDEO_CATALOG.map((item) => {
                        const meta = cachedVideos[item.id];
                        const mbLabel = meta ? `${(meta.byteLength / (1024 * 1024)).toFixed(1)} MB` : null;
                        return (
                          <div
                            key={item.id}
                            data-testid={`demo-video-card-${item.tourId}`}
                            style={{
                              padding: 12,
                              borderRadius: 10,
                              border: '1px solid var(--border-hairline)',
                              background: 'var(--bg-app)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 8,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                                {isAr ? item.titleAr : item.titleEn}
                              </span>
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 600,
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  background: meta ? 'rgba(16, 185, 129, 0.16)' : 'rgba(148, 163, 184, 0.16)',
                                  color: meta ? '#10b981' : 'var(--text-secondary)',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {meta
                                  ? `${isAr ? 'محفوظ أوفلاين' : 'Cached'} · ${mbLabel}`
                                  : `${item.durationLabel} · ${isAr ? 'غير محفوظ' : 'Not Cached'}`}
                              </span>
                            </div>

                            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5, flex: 1 }}>
                              {isAr ? item.summaryAr : item.summaryEn}
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                              {onStartTour && (
                                <button
                                  type="button"
                                  className="sf-btn sf-btn-primary"
                                  style={{ fontSize: 11, minHeight: 26, padding: '2px 9px', gap: 4 }}
                                  onClick={() => onStartTour(item.tourId)}
                                >
                                  <Sparkles size={11} aria-hidden="true" />
                                  <span>{isAr ? 'جولة حية' : 'Live Tour'}</span>
                                </button>
                              )}
                              {meta ? (
                                <>
                                  <button
                                    type="button"
                                    className="sf-btn"
                                    style={{ fontSize: 11, minHeight: 26, padding: '2px 9px', gap: 4 }}
                                    onClick={() => handlePlayCachedVideo(item)}
                                  >
                                    <Play size={11} aria-hidden="true" />
                                    <span>{isAr ? 'تشغيل' : 'Play Video'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="sf-btn sf-icon-btn"
                                    title={isAr ? 'حذف من الكاش' : 'Remove cached clip'}
                                    onClick={() => handleRemoveCachedVideo(item.id)}
                                    style={{ minWidth: 26, minHeight: 26 }}
                                  >
                                    <Trash2 size={11} aria-hidden="true" />
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="sf-btn"
                                    data-testid={`download-demo-video-${item.tourId}`}
                                    disabled={downloadingVideoId === item.id}
                                    style={{ fontSize: 11, minHeight: 26, padding: '2px 9px', gap: 4 }}
                                    onClick={() => handleDownloadDemoVideo(item)}
                                  >
                                    <Download size={11} aria-hidden="true" />
                                    <span>
                                      {downloadingVideoId === item.id
                                        ? isAr
                                          ? 'جاري التحميل…'
                                          : 'Downloading…'
                                        : isAr
                                        ? 'تحميل وحفظ'
                                        : 'Download & Cache'}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    className="sf-btn"
                                    style={{ fontSize: 11, minHeight: 26, padding: '2px 9px', gap: 4 }}
                                    onClick={() => {
                                      pendingUploadVideoIdRef.current = item.id;
                                      uploadInputRef.current?.click();
                                    }}
                                    title={isAr ? 'أو اختر ملف فيديو من جهازك' : 'Or load a local video file'}
                                  >
                                    <FolderUp size={11} aria-hidden="true" />
                                    <span>{isAr ? 'ملف محلي' : 'Local Clip'}</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Interactive Onboarding Checklist inside Quick Start chapter */}
                {displayedSection.id === 'onboarding' && !normalizedQuery && (
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 10,
                      border: '1px solid var(--border-strong)',
                      background: 'var(--bg-app)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                        {isAr
                          ? `قائمة التأهيل العملي (${completedCount} / ${ONBOARDING_TASKS.length} مكتمل)`
                          : `First-Time Onboarding Checklist (${completedCount} / ${ONBOARDING_TASKS.length} completed)`}
                      </div>
                      {completedCount > 0 && (
                        <button type="button" className="sf-btn" style={{ fontSize: 11, minHeight: 24 }} onClick={resetProgress}>
                          {isAr ? 'إعادة التعيين' : 'Reset'}
                        </button>
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {ONBOARDING_TASKS.map((task) => {
                        const done = Boolean(completedTasks[task.id]);
                        return (
                          <div
                            key={task.id}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 10,
                              padding: '8px 10px',
                              borderRadius: 8,
                              background: 'var(--bg-surface)',
                              border: '1px solid var(--border-hairline)',
                            }}
                          >
                            <button
                              type="button"
                              aria-pressed={done}
                              aria-label={isAr ? task.titleAr : task.titleEn}
                              onClick={() => toggleTask(task.id)}
                              style={{
                                background: 'none',
                                border: 'none',
                                padding: 2,
                                cursor: 'pointer',
                                color: done ? 'var(--accent-primary)' : 'var(--text-muted)',
                                flexShrink: 0,
                              }}
                            >
                              {done ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                            </button>
                            <div style={{ flex: 1 }}>
                              <div
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: 600,
                                  color: 'var(--text-primary)',
                                  textDecoration: done ? 'line-through' : 'none',
                                  opacity: done ? 0.72 : 1,
                                }}
                              >
                                {isAr ? task.titleAr : task.titleEn}
                              </div>
                              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                                {isAr ? task.hintAr : task.hintEn}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="sf-btn"
                              style={{ fontSize: 11, minHeight: 24, padding: '2px 8px', flexShrink: 0 }}
                              onClick={() => setActiveSection(task.jumpSection)}
                            >
                              <HelpCircle size={11} aria-hidden="true" />
                              <span>{isAr ? 'الشرح' : 'Guide'}</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {displayedSection.cards.map((card, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: 14,
                      borderRadius: 10,
                      border: '1px solid var(--border-hairline)',
                      background: 'var(--bg-app)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                      <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                        {isAr ? card.titleAr : card.titleEn}
                      </span>
                      {(card.badgeEn || card.badgeAr) && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            padding: '1px 7px',
                            borderRadius: 999,
                            background: 'rgba(59, 130, 246, 0.16)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          {isAr ? card.badgeAr : card.badgeEn}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: 12.5,
                        lineHeight: 1.65,
                        color: 'var(--text-secondary)',
                        whiteSpace: 'pre-line',
                      }}
                    >
                      {isAr ? card.bodyAr : card.bodyEn}
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default HelpOnboardingDialog;
