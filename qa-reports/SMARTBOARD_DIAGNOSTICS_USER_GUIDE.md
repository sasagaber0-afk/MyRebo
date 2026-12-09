# SlideFlow Studio — دليل تشغيل مسجل الأعطال على السبورة الذكية / Smart Board Diagnostics Guide

هذا الدليل مخصص للدكتور أو المُشغّل أثناء المحاضرة الفعلية على جهاز **Windows** المتصل بالسبورة الذكية لجمع بيانات دقيقة ومجهولة الهوية في حال حدوث تجمّد مؤقت. لا يرفع النظام أي ملفات عبر الإنترنت تلقائياً، ولا يلتقط محتوى الشرائح أو بيانات المرضى.

---

## الخطوات باللغة العربية

1. **قبل بدء المحاضرة:**
   - افتح مجلد `scripts/qa/` (أو المجلد المرسل لك) وشغّل الملف:
     **`Run-SlideFlow-SmartBoard-Diagnostics.bat`** بنقرتين (Double Click).
   - ستفتح نافذة سوداء صغيرة وتقوم تلقائياً بتشغيل مراقب الموارد ثم فتح برنامج **SlideFlow Studio** مع تفعيل مسجل الأعطال (`SLIDEFLOW_DIAGNOSTICS=1`).
2. **أثناء المحاضرة:**
   - استخدم البرنامج والسبورة الذكية وشاشة العرض (Presenter / Audience) بالطريقة المعتادة تماماً.
3. **إذا حدث تجمّد مؤقت (مثلاً 20–30 ثانية):**
   - **لا تغلق البرنامج بالقوة (Task Manager)**؛ انتظر حتى يعود للاستجابة من تلقاء نفسه.
   - دوّن الساعة التقريبية لحدوث التجمّد.
   - يمكنك أيضاً (اختيارياً بعد عودة الاستجابة) فتح **Settings → General & Display** والضغط على **Mark Freeze Incident** لتعليم وقت الحدث يدوياً، أو **Export Local Diagnostics** لحفظ نسخة فورية محلياً.
4. **بعد انتهاء المحاضرة:**
   - أغلق برنامج **SlideFlow Studio** بشكل طبيعي.
   - ستجمع الأداة تلقائياً سجلات مسجل الأعطال الداخلية + سجل الموارد + أحداث Windows Event Log ذات الصلة (App Hang 1002 / Display Driver 4101 / Resource Exhaustion 2004)، وتنشئ ملفاً مضغوطاً واحداً على سطح المكتب باسم:
     `SlideFlow-SmartBoard-Diagnostics-<timestamp>.zip`
   - أرسل هذا الملف المضغوط للمراجعة.

---

## English Instructions (On-Site Lecture Workflow)

1. **Before Starting the Lecture:**
   - Double-click **`Run-SlideFlow-SmartBoard-Diagnostics.bat`** (no admin privileges or PowerShell typing required).
   - It launches `capture_smartboard_session.ps1` in the background and starts SlideFlow Studio with `SLIDEFLOW_DIAGNOSTICS=1`.
2. **During the Lecture:**
   - Teach normally with your Smart Board, Presenter/Audience displays, and lecture files.
3. **If an Intermittent Freeze Occurs:**
   - **Do not kill the app.** Wait for auto-recovery and note the wall-clock time.
   - Optionally open **Settings → General & Display** and click **Mark Freeze Incident**.
4. **After the Lecture:**
   - Close SlideFlow Studio normally.
   - The script automatically runs `inspect_smartboard_windows_events.ps1` (redacting usernames/paths and marking restricted channels as `UNAVAILABLE`) and creates one ZIP archive on your Desktop:
     `%USERPROFILE%\Desktop\SlideFlow-SmartBoard-Diagnostics-<timestamp>.zip`
   - Share that ZIP for analysis. **Zero files are ever uploaded automatically.**
