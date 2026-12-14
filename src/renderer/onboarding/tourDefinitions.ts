import type { AppMode } from '@shared/documentModel';
import type { HelpSectionId } from '../components/HelpOnboardingDialog';

export type TourId =
  | 'quickstart'
  | 'documents'
  | 'navigation'
  | 'multipane'
  | 'annotations'
  | 'video'
  | 'dicom'
  | 'smartboard';

export type TourLang = 'en' | 'ar';
export type TourPlacement = 'top' | 'bottom' | 'left' | 'right' | 'center';

export interface TourStep {
  targetTourId?: string;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  fallbackHintEn?: string;
  fallbackHintAr?: string;
  recommendedMode?: AppMode;
  placement?: TourPlacement;
}

export interface SpotlightTourDefinition {
  id: TourId;
  sectionId: Exclude<HelpSectionId, 'videos-roadmap'>;
  titleEn: string;
  titleAr: string;
  subtitleEn: string;
  subtitleAr: string;
  estimatedMinutes: number;
  steps: TourStep[];
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

export interface PopoverSize {
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export const SPOTLIGHT_TOURS: SpotlightTourDefinition[] = [
  {
    id: 'quickstart',
    sectionId: 'onboarding',
    titleEn: 'Quick Start & Workspaces',
    titleAr: 'البداية السريعة وأوضاع العمل',
    subtitleEn: 'Open content, switch modes, manage displays, and reach Help anytime.',
    subtitleAr: 'افتح ملفاتك، بدّل بين أوضاع العمل، أدر الشاشات، وافتح المساعدة في أي وقت.',
    estimatedMinutes: 1,
    steps: [
      {
        targetTourId: 'tour-file-menu',
        titleEn: '1. File Menu & Formats',
        titleAr: '1. قائمة File وفتح المحتوى',
        bodyEn: 'Open PPTX, PDF, DICOM folders, Medical Videos, or load/save portable Teaching Sessions (.sfsession) from here.',
        bodyAr: 'افتح عروض PPTX أو PDF أو مجلدات DICOM أو الفيديو الطبي، أو احفظ/حمّل جلسات التدريس (.sfsession) من هنا.',
        fallbackHintEn: 'Switch away from Presenter Mode to open the top File command menu.',
        fallbackHintAr: 'انتقل من وضع Presenter إلى Reading أو Smart Board لإظهار قائمة File.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-mode-switcher',
        titleEn: '2. Four Teaching Workspace Modes',
        titleAr: '2. أربعة أوضاع للتدريس والعرض',
        bodyEn: 'Switch smoothly between Reading, Presenter (dual-screen console), Smart Board (touch-first), and Edit Mode.',
        bodyAr: 'بدّل بسلاسة بين Reading وPresenter (شاشة المحاضر) وSmart Board (للمس والسبورة) وEdit Mode للتعديل.',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-display-manager',
        titleEn: '3. Laptop + Smart Board + Projector',
        titleAr: '3. ربط اللابتوب والسبورة والبروجكتور',
        bodyEn: 'Configure interactive vs. passive displays and choose Operator Priority, Doctor Priority, or Shared Control.',
        bodyAr: 'اضبط شاشة السبورة التفاعلية والبروجكتور وحدد أولوية التحكم (المشغّل، الطبيب، أو مشترك).',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-help-button',
        titleEn: '4. Help Center Anytime (F1)',
        titleAr: '4. مركز المساعدة في أي وقت (F1)',
        bodyEn: 'Click Help or press F1 anytime to browse all chapters, search gestures in Arabic or English, or replay a Spotlight Tour.',
        bodyAr: 'اضغط Help أو مفتاح F1 في أي لحظة لفتح الدليل الكامل والبحث بالعربي والإنجليزي وإعادة الجولات التفاعلية.',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'documents',
    sectionId: 'documents',
    titleEn: 'Documents, Export & Search',
    titleAr: 'المستندات والتصدير والبحث',
    subtitleEn: 'Quick file access, filtered PDF/image export, bilingual search, and Teaching Cases.',
    subtitleAr: 'فتح الملفات السريع، التصدير، البحث العربي/الإنجليزي، ومنظم الحالات.',
    estimatedMinutes: 1,
    steps: [
      {
        targetTourId: 'tour-open-file',
        titleEn: '1. Quick Open Any Lecture Media',
        titleAr: '1. فتح سريع لأي ملف محاضرة',
        bodyEn: 'Click here (or drag and drop onto the canvas) to open PPTX, legacy PPT, PDF, DICOM stacks, or video clips.',
        bodyAr: 'اضغط هنا (أو اسحب الملف مباشرة إلى اللوحة) لفتح عروض PowerPoint أو PDF أو DICOM أو فيديو.',
        fallbackHintEn: 'Switch to Reading, Smart Board, or Edit Mode to access the quick-open toolbar icon.',
        fallbackHintAr: 'انتقل لوضع Reading أو Smart Board أو Edit لإظهار أيقونة الفتح السريع.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-export-btn',
        titleEn: '2. Filtered PDF / Image Export',
        titleAr: '2. التصدير مع الطبقات والفلاتر',
        bodyEn: 'Export high-resolution PDF, PNG, or JPEG snapshots preserving visible medical layers and radiology filters.',
        bodyAr: 'صدّر شرائحك كـ PDF أو صور بدقة عالية مع تضمين الطبقات الظاهرة وفلاتر الأشعة.',
        fallbackHintEn: 'Switch away from Presenter Mode to show the Export button in the top command bar.',
        fallbackHintAr: 'اخرج من وضع Presenter لعرض زر التصدير في الشريط العلوي.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-search-btn',
        titleEn: '3. Bilingual Arabic & English Search',
        titleAr: '3. البحث العربي والإنجليزي الشامل',
        bodyEn: 'Search across slide text, speaker notes, and handwritten text annotations with instant slide jump.',
        bodyAr: 'ابحث في نصوص الشرائح وملاحظات المحاضر والتعليقات النصية بالعربية والإنجليزية.',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-case-btn',
        titleEn: '4. Clinical Teaching Case Organizer',
        titleAr: '4. منظم الحالات التدريسية',
        bodyEn: 'Group imaging series, clinical history, findings, and structured teaching checklists alongside your slides.',
        bodyAr: 'اجمع تاريخ الحالة، النتائج التشخيصية، وقائمة النقاط التعليمية مع شرائح المحاضرة.',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'navigation',
    sectionId: 'navigation',
    titleEn: 'Smooth Zoom, Pan & Slide Browser',
    titleAr: 'التكبير السلس والتنقل ومتصفح الشرائح',
    subtitleEn: 'Full canvas presentation, visual slide grid, and precision View controls.',
    subtitleAr: 'عرض ملء الشاشة، شبكة الشرائح، وقائمة التحكم بالعرض.',
    estimatedMinutes: 1,
    steps: [
      {
        targetTourId: 'tour-full-canvas',
        titleEn: '1. Full Canvas Toggle (F)',
        titleAr: '1. وضع ملء اللوحة (F)',
        bodyEn: 'Hide sidebars instantaneously with one click or key F while keeping smooth 10%–3600% focal wheel/pinch zoom.',
        bodyAr: 'أخفِ الألواح الجانبية بنقرة واحدة أو بحرف F للاستفادة الكاملة من الشاشة مع التكبير السلس.',
        fallbackHintEn: 'Available in Reading, Smart Board, and Edit modes.',
        fallbackHintAr: 'متاح في أوضاع Reading وSmart Board وEdit.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-slide-browser',
        titleEn: '2. Full-Screen Slide Browser (Shift+G)',
        titleAr: '2. متصفح الشرائح الكامل (Shift+G)',
        bodyEn: 'View all slides or thumbnails in a grid to jump directly, filter favorites, or organize lecture flow.',
        bodyAr: 'استعرض كل الشرائح في شبكة واسعة للانتقال السريع أو تمييز المفضلة.',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-view-menu',
        titleEn: '3. View Presets & Diagnostics',
        titleAr: '3. قائمة View وضبط الرؤية',
        bodyEn: 'Access Fit Slide, Fit Width, 100%–3600% presets, Grid guides, Dark/Light Theme, and Performance Diagnostics.',
        bodyAr: 'اضبط الملاءمة والـ Zoom حتى 3600% والشبكة والمظهر الفاتح/الداكن ومؤشرات الأداء.',
        fallbackHintEn: 'Exit Presenter Mode to open the View menu bar.',
        fallbackHintAr: 'انتقل لوضع Reading أو Smart Board لإظهار قائمة View.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'multipane',
    sectionId: 'multipane',
    titleEn: 'Multi-Pane Comparison (1×2 / 2×2)',
    titleAr: 'المقارنة متعددة اللوحات (1×2 / 2×2)',
    subtitleEn: 'Compare multiple studies side by side with independent or deliberately linked controls.',
    subtitleAr: 'قارن الأشعة والفيديوهات في وقت واحد بتحكم مستقل أو مترابط.',
    estimatedMinutes: 1,
    steps: [
      {
        targetTourId: 'tour-split-view',
        titleEn: '1. Enable Split / Quad Comparison',
        titleAr: '1. تفعيل التقسيم (1×2 أو 2×2)',
        bodyEn: 'Toggle Split View here, then use the top split bar to switch between 1×2 and 2×2 layouts and Sync Options.',
        bodyAr: 'فعّل Split View من هنا، ثم اختر بين 1×2 و2×2 وخيارات الربط (Zoom / Annotations / Video / W/L / Z-Lock).',
        fallbackHintEn: 'Switch to Reading or Smart Board mode to toggle Split View.',
        fallbackHintAr: 'انتقل لوضع Reading أو Smart Board لتفعيل Split View.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-annotation-dock',
        titleEn: '2. Per-Pane Annotation & Undo Isolation',
        titleAr: '2. عزل الرسم والتراجع داخل كل لوحة',
        bodyEn: 'When Link Annotations is OFF in Sync Options, drawing, erasing, and Undo only affect the focused pane.',
        bodyAr: 'عندما يكون Link Annotations مغلقاً، يظل الرسم والممحاة والتراجع معزولاً في اللوحة المحددة فقط.',
        fallbackHintEn: 'Toggle the Tools button to show the floating Annotation Dock.',
        fallbackHintAr: 'اضغط زر Tools لإظهار شريط أدوات الرسم العائم.',
        placement: 'top',
      },
      {
        targetTourId: 'tour-display-manager',
        titleEn: '3. Mirrored Multi-Pane Audience View',
        titleAr: '3. عكس المقارنة كاملة للجمهور',
        bodyEn: 'Audience windows mirror your full 1×2 or 2×2 layout, viewports, W/L, and cine frame state cleanly.',
        bodyAr: 'تعرض نافذة الجمهور نفس تقسيم 1×2 و2×2 وحالة الفيديو والأشعة بدقة كاملة.',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'annotations',
    sectionId: 'annotations',
    titleEn: 'Annotations, 5 Layers & Eraser',
    titleAr: 'الرسم والطبقات الطبية والممحاة',
    subtitleEn: 'Locate the floating dock, medical layers, partial eraser, and clinical pins.',
    subtitleAr: 'تعرّف على الشريط العائم، الطبقات الخمس، الممحاة الجزئية، ودبابيس الاختبار.',
    estimatedMinutes: 1,
    steps: [
      {
        targetTourId: 'tour-tools-toggle',
        titleEn: '1. Show or Hide the Floating Tools Dock (T)',
        titleAr: '1. إظهار وإخفاء شريط الأدوات (T)',
        bodyEn: 'Toggle the movable dock anytime or drag its grip/edges to resize and snap it to any corner.',
        bodyAr: 'أظهر أو أخفِ الشريط في أي وقت بحرف T، واسحبه من المقبض لتغيير مكانه أو حجمه.',
        fallbackHintEn: 'Switch to Reading or Smart Board mode to access the floating Tools dock.',
        fallbackHintAr: 'انتقل لوضع Reading أو Smart Board للوصول لزر Tools.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-annotation-dock',
        titleEn: '2. 22 Tools + 5 Persistent Medical Layers',
        titleAr: '2. 22 أداة رسم + 5 طبقات طبية',
        bodyEn: 'Pick Pen, Highlighter, Arrow, Eraser, Quiz Pin, or Clinical Ruler, then open Layers to switch, hide, or lock each layer.',
        bodyAr: 'اختر القلم أو المظلّل أو الممحاة أو دبابيس الاختبار أو المسطرة، وبدّل بين الطبقات الخمس من زر Layers.',
        fallbackHintEn: 'Click the Tools button in the top bar if the floating dock is currently minimized.',
        fallbackHintAr: 'اضغط زر Tools بالأعلى إذا كان شريط الأدوات مخفياً.',
        placement: 'top',
      },
    ],
  },
  {
    id: 'video',
    sectionId: 'video',
    titleEn: 'Medical Video Bar & Gestures',
    titleAr: 'شريط الفيديو الطبي والإيماءات',
    subtitleEn: 'Move/hide the bar and scrub frames forward or backward smoothly.',
    subtitleAr: 'حرك أو أخفِ شريط الفيديو، وقدّم/أرجع الإطارات بسهولة.',
    estimatedMinutes: 1,
    steps: [
      {
        targetTourId: 'tour-video-bar',
        titleEn: '1. Movable & Unobstructed Cine Bar',
        titleAr: '1. شريط الفيديو العائم',
        bodyEn: 'Step -5f/-1f/+1f/+5f, Freeze Frame, adjust playback rate (0.25x–2x), and choose your clip’s CFR FPS preset.',
        bodyAr: 'قدّم/أرجع بالـ Frame، جمّد الإطار (Freeze)، غيّر السرعة، واختر معدل الإطارات (FPS) المناسب.',
        fallbackHintEn: 'Open a slide with an embedded medical video (e.g. from SlideFlow Test Media) so the live video bar appears on screen.',
        fallbackHintAr: 'افتح شريحة تحتوي على فيديو طبي ليظهر الشريط العائم مباشرة أثناء الشرح.',
        placement: 'top',
      },
      {
        targetTourId: 'tour-video-drag',
        titleEn: '2. Drag Handle — Move Anywhere',
        titleAr: '2. مقبض التحريك — اسحبه لأي مكان',
        bodyEn: 'Grab these six dots to drag the control bar anywhere in the pane so it never covers anatomy. Double-click to reset.',
        bodyAr: 'اسحب هذا المقبض لتحريك شريط الفيديو لأي ركن في الشاشة بعيداً عن الصورة، واضغط مرتين لإرجاعه للمنتصف.',
        fallbackHintEn: 'Shown on the left side of any open video control bar.',
        fallbackHintAr: 'يظهر على يسار شريط أي فيديو مفتوح.',
        placement: 'top',
      },
      {
        targetTourId: 'tour-video-scrub',
        titleEn: '3. Gesture Scrub Mode (↔) + Swipe',
        titleAr: '3. التقديم والترجيع بالإيماءات (↔)',
        bodyEn: 'Turn this ON to drag left/right anywhere over the video. You can also 2-finger horizontal swipe on trackpad or hold Alt/Option + Scroll.',
        bodyAr: 'فعّل زر ↔ ثم اسحب يميناً ويساراً فوق الفيديو، أو اسحب بإصبعين أفقياً على التاتش باد، أو Alt/Option + عجلة الماوس.',
        fallbackHintEn: 'Available on the video control bar whenever a video clip is displayed.',
        fallbackHintAr: 'متاح على شريط التحكم لأي فيديو مفتوح.',
        placement: 'top',
      },
      {
        targetTourId: 'tour-video-hide',
        titleEn: '4. Hide & Restore Anytime',
        titleAr: '4. إخفاء وإظهار الشريط بنقرة',
        bodyEn: 'Click Eye-Off to minimize the entire bar into a tiny corner pill ("Controls") for 100% clean video viewing.',
        bodyAr: 'اضغط أيقونة العين لإخفاء الشريط بالكامل وتحويله لزر صغير "Controls" وإرجاعه وقتما تشاء.',
        fallbackHintEn: 'Located on the top-right end of the floating video control bar.',
        fallbackHintAr: 'يوجد في نهاية شريط الفيديو العائم لإخفائه وإظهاره.',
        placement: 'top',
      },
    ],
  },
  {
    id: 'dicom',
    sectionId: 'dicom',
    titleEn: 'DICOM, W/L, Measurements & 3D MPR',
    titleAr: 'صور DICOM والقياسات والـ 3D MPR',
    subtitleEn: 'Open studies cleanly, apply clinical filters, measure ROI/Cobb, and inspect MPR.',
    subtitleAr: 'فتح الدراسات الطبية، ضبط W/L، القياسات السريرية، وإعادة البناء 3D MPR.',
    estimatedMinutes: 1,
    steps: [
      {
        targetTourId: 'tour-open-file',
        titleEn: '1. Open DICOM Files or Folders',
        titleAr: '1. فتح ملفات ومجلدات DICOM',
        bodyEn: 'Use File -> Open DICOM Series / Folder (or drag a study folder) to group series by Patient-Space geometry.',
        bodyAr: 'من قائمة File اختر Open DICOM Series / Folder أو اسحب مجلد الأشعة لترتيب المقاطع هندسياً.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-annotation-dock',
        titleEn: '2. Ruler, Angle, Cobb, ROI & W/L',
        titleAr: '2. المسطرة، الزوايا، ROI، وضبط W/L',
        bodyEn: 'Right-drag vertically/horizontally to adjust Window/Level, click the Radiology icon for presets & PHI mask, or pick Ruler/Cobb/ROI.',
        bodyAr: 'اسحب بالزر الأيمن لضبط W/L، أو استخدم زر Radiology للإعدادات وقناع الخصوصية، وأدوات القياس الطبي.',
        fallbackHintEn: 'Show the Tools dock (press T) or switch to Reading/Smart Board mode to highlight the dock.',
        fallbackHintAr: 'اضغط حرف T لإظهار شريط الأدوات العائم أو انتقل لوضع Reading/Smart Board.',
        recommendedMode: 'reading',
        placement: 'top',
      },
      {
        targetTourId: 'tour-split-view',
        titleEn: '3. Compare CT/MR Series with Z-Lock',
        titleAr: '3. مقارنة السلاسل عبر Z-Lock وMPR 3D',
        bodyEn: 'Compare two DICOM series side by side with Z-Lock enabled, or click MPR 3D in the studio dock for Axial/Coronal/Sagittal views.',
        bodyAr: 'قارن بين سلسلتين مع قفل Z-Lock أو افتح MPR 3D لعرض المقاطع الثلاثة المتزامنة وMIP/MinIP.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'smartboard',
    sectionId: 'smartboard',
    titleEn: 'Smart Board, Presenter & Displays',
    titleAr: 'السبورة الذكية ووضع المحاضر والشاشات',
    subtitleEn: 'Configure touch modes, start dual-screen presenting, and manage input policies.',
    subtitleAr: 'تجهيز أوضاع اللمس، بدء العرض الثنائي، وضبط الإعدادات.',
    estimatedMinutes: 1,
    steps: [
      {
        targetTourId: 'tour-mode-switcher',
        titleEn: '1. Switch to Smart Board Mode',
        titleAr: '1. التبديل لوضع Smart Board',
        bodyEn: 'Smart Board Mode enlarges touch targets and unlocks the 5 Medical Touch modes (Navigate, Ink, W/L Drag, Slice Scrub, Touch Lock).',
        bodyAr: 'وضع Smart Board يكبّر الأزرار للمس ويفتح أوضاع اللمس الطبية الخمسة (بما فيها Touch Lock لمنع اللمس العرضي).',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-start-presenter',
        titleEn: '2. Launch Presenter Console',
        titleAr: '2. بدء شاشة المحاضر Presenter',
        bodyEn: 'Monitor timer, speaker notes, next slide preview, Freeze Audience, and Blackout without changing what students see.',
        bodyAr: 'راقب المؤقت والملاحظات والشريحة القادمة وتحكم في تجميد أو تعتيم شاشة الجمهور.',
        fallbackHintEn: 'Shown when not already inside Presenter Mode.',
        fallbackHintAr: 'يظهر خارج وضع Presenter لبدء العرض التقديمي.',
        recommendedMode: 'reading',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-display-manager',
        titleEn: '3. Assign Interactive Smart Board vs. Projector',
        titleAr: '3. تحديد السبورة التفاعلية والبروجكتور',
        bodyEn: 'Open Display Manager to connect an Interactive Smart Board window alongside a clean Passive Audience projector.',
        bodyAr: 'افتح Display Manager لفتح نافذة سبورة تفاعلية وأخرى للجمهور خالية من القوائم.',
        placement: 'bottom',
      },
      {
        targetTourId: 'tour-settings-btn',
        titleEn: '4. Palm Rejection, Stylus & Gestures',
        titleAr: '4. سياسة القلم وراحة اليد والإيماءات',
        bodyEn: 'Customize Stylus vs. Finger policy, Reach Dock position, GPU acceleration, and Windows Resource Profiles in Settings.',
        bodyAr: 'اضبط سياسة القلم/راحة اليد، وموضع شريط الوصول، وخيارات الأداء للأجهزة المتوسطة والاقتصادية من Settings.',
        placement: 'bottom',
      },
    ],
  },
];

const TOUR_MAP = new Map<TourId, SpotlightTourDefinition>(SPOTLIGHT_TOURS.map((t) => [t.id, t]));

export function getTourById(id: TourId): SpotlightTourDefinition | null {
  return TOUR_MAP.get(id) ?? null;
}

export function getTourForHelpSection(sectionId: HelpSectionId): SpotlightTourDefinition | null {
  if (sectionId === 'videos-roadmap') return null;
  return SPOTLIGHT_TOURS.find((t) => t.sectionId === sectionId) ?? null;
}

/**
 * Computes a clamped fixed viewport position for the Spotlight Tour card so it stays
 * clearly next to the highlighted element without overflowing viewport edges.
 */
export function computeTourPopoverPosition(
  targetRect: RectLike | null,
  viewport: ViewportSize,
  popover: PopoverSize,
  preferredPlacement: TourPlacement = 'bottom'
): { left: number; top: number; placement: TourPlacement } {
  const pad = 14;
  const gap = 14;
  const vw = Math.max(320, viewport.width);
  const vh = Math.max(240, viewport.height);
  const pw = Math.min(popover.width, vw - pad * 2);
  const ph = Math.min(popover.height, vh - pad * 2);

  const clampLeft = (x: number) => Math.max(pad, Math.min(vw - pw - pad, Math.round(x)));
  const clampTop = (y: number) => Math.max(pad, Math.min(vh - ph - pad, Math.round(y)));

  if (!targetRect || targetRect.width <= 0 || targetRect.height <= 0 || preferredPlacement === 'center') {
    return {
      left: clampLeft((vw - pw) / 2),
      top: clampTop((vh - ph) / 2),
      placement: 'center',
    };
  }

  const fitsBelow = targetRect.bottom + gap + ph <= vh - pad;
  const fitsAbove = targetRect.top - gap - ph >= pad;
  const fitsRight = targetRect.right + gap + pw <= vw - pad;
  const fitsLeft = targetRect.left - gap - pw >= pad;

  let resolved: TourPlacement = preferredPlacement;
  if (preferredPlacement === 'bottom' && !fitsBelow && fitsAbove) resolved = 'top';
  else if (preferredPlacement === 'top' && !fitsAbove && fitsBelow) resolved = 'bottom';
  else if (preferredPlacement === 'right' && !fitsRight && fitsLeft) resolved = 'left';
  else if (preferredPlacement === 'left' && !fitsLeft && fitsRight) resolved = 'right';

  const centerTargetX = targetRect.left + targetRect.width / 2;
  const centerTargetY = targetRect.top + targetRect.height / 2;

  if (resolved === 'top') {
    return {
      left: clampLeft(centerTargetX - pw / 2),
      top: clampTop(targetRect.top - gap - ph),
      placement: 'top',
    };
  }
  if (resolved === 'bottom') {
    return {
      left: clampLeft(centerTargetX - pw / 2),
      top: clampTop(targetRect.bottom + gap),
      placement: 'bottom',
    };
  }
  if (resolved === 'left') {
    return {
      left: clampLeft(targetRect.left - gap - pw),
      top: clampTop(centerTargetY - ph / 2),
      placement: 'left',
    };
  }
  if (resolved === 'right') {
    return {
      left: clampLeft(targetRect.right + gap),
      top: clampTop(centerTargetY - ph / 2),
      placement: 'right',
    };
  }

  return {
    left: clampLeft((vw - pw) / 2),
    top: clampTop((vh - ph) / 2),
    placement: 'center',
  };
}
