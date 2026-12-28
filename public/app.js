// Blancoo frontend — single-page app (Arabic / French, Oran only).
// Talks to the /api/* backend. Session cookie is HttpOnly; state-changing
// calls send the CSRF token returned by /api/me.
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
let LANG = localStorage.getItem('blancoo-lang') || 'ar';
let ME = null; // {user, shop, courier} from /api/me
let VIEW = 'home';

const T = {
  ar: {
    login: 'تسجيل الدخول', email: 'البريد الإلكتروني', password: 'كلمة السر', name: 'الاسم الكامل',
    phone: 'رقم الهاتف', register: 'إنشاء حساب', forgot: 'نسيت كلمة السر؟', logout: 'تسجيل الخروج',
    // GOOGLE SIGN-IN (idea #32, 22 Dec 2026)
    googleSignIn: 'الدخول عبر Google', googleNoAccount: 'لا يوجد حساب بهذا البريد الإلكتروني في Blancoo — أنشئ حساباً أولاً',
    googleFailed: 'تعذّر الدخول عبر Google — أعد المحاولة',
    merchant: 'محل', courier: 'مندوب', admin: 'الإدارة',
    home: 'الرئيسية', orders: 'الطلبات', newOrder: 'طلب جديد', wallet: 'المحفظة', customers: 'الزبائن',
    notifications: 'الإشعارات', support: 'الدعم', account: 'حسابي', map: 'الخريطة', shops: 'المحلات',
    couriers: 'المندوبون', finance: 'المالية', accounts: 'الحسابات', backups: 'النسخ الاحتياطي',
    errors: 'الأخطاء', audit: 'سجل التدقيق', stats: 'الأرقام', alerts: 'التنبيهات',
    todayOrders: 'طلبات اليوم', deliveredToday: 'تم تسليمها اليوم', pendingOrders: 'بانتظار المراجعة', waitingOrders: 'بانتظار مندوب',
    pendingShops: 'محلات بانتظار القبول', pendingCouriers: 'مندوبون بانتظار القبول', onlineCouriers: 'مندوبون متصلون',
    blancooFees: 'رسوم Blancoo', total: 'المجموع', food: 'ثمن الأكل', delivery: 'التوصيل',
    customer: 'الزبون', address: 'العنوان', commune: 'البلدية', status: 'الحالة', actions: 'إجراءات',
    approve: 'قبول', reject: 'رفض', suspend: 'تعليق', activate: 'تفعيل', assign: 'تعيين',
    autoAssign: 'تعيين أقرب مندوب', save: 'حفظ', cancel: 'إلغاء', close: 'إغلاق', send: 'إرسال',
    back: 'رجوع', search: 'بحث', all: 'الكل', noData: 'لا يوجد شيء بعد', loadFailed: 'تعذّر تحميل البيانات — أعد المحاولة', noOnlineCouriers: 'لا يوجد مندوبون متصلون الآن', gpsStale: 'قديم', retry: 'إعادة المحاولة',
    orderNum: 'رقم الطلب', deliveryCode: 'رمز التسليم', distance: 'المسافة', eta: 'الوقت المتوقع',
    createOrder: 'إنشاء طلب توصيل', customerName: 'اسم الزبون', customerSurname: 'لقب الزبون',
    customerPhone: 'هاتف الزبون', customerAddress: 'عنوان الزبون بالتفصيل', foodPrice: 'ثمن الأكل (دج)',
    items: 'محتوى الطلب', notes: 'ملاحظات', prep: 'وقت التجهيز', prepNow: 'جاهز الآن',
    submitOrder: 'إرسال الطلب', waitingReview: 'بانتظار مراجعة إدارة Blancoo',
    emailVerified: 'البريد مؤكد', emailNotVerified: 'البريد غير مؤكد',
    goOnline: 'ابدأ العمل', goOffline: 'أوقف العمل', gpsNeeded: 'شارك موقع GPS داخل وهران لتبدأ العمل',
    availableOrders: 'طلبات متاحة', myOrders: 'طلباتي', rewards: 'المكافآت', accept: 'قبول', decline: 'رفض',
    arrivedShop: 'وصلت إلى المحل', pickedUp: 'استلمت الطلب', arrivedCustomer: 'وصلت إلى الزبون',
    delivered: 'سلّمت الطلب', enterCode: 'أدخل الرمز الذي يعطيه لك الزبون', deliver: 'تأكيد التسليم',
    earnings: 'الأرباح', acceptance: 'نسبة القبول', firstWeek: 'أول أسبوع: 10 طلبات = 1500 دج',
    referral: 'ادعُ صديقاً: 2000 دج', referralCode: 'رمز الدعوة الخاص بك',
    tradeName: 'الاسم التجاري', shopName: 'اسم المحل', street: 'الشارع', openHours: 'أوقات العمل',
    registerNumber: 'رقم السجل التجاري', registerDocument: 'وثيقة السجل التجاري', registerDocumentMissing: 'لا توجد وثيقة مرفوعة بعد', specialty: 'التخصص', vehicle: 'المركبة', motorbike: 'دراجة نارية',
    car: 'سيارة', bicycle: 'دراجة', documents: 'الوثائق', twofa: 'رمز التحقق (6 أرقام)',
    twofaHint: 'أرسلنا رمزاً إلى بريدك الإلكتروني. صالح 30 دقيقة.',
    resetCode: 'رمز إعادة التعيين (6 أرقام)', newPassword: 'كلمة السر الجديدة',
    setupTitle: 'إنشاء حساب الإدارة', setupHint: 'لا يوجد حساب إدارة بعد. أنشئ حساب المالك — كلمة سر قوية 8 أحرف فأكثر. التحقق بخطوتين مفعّل.',
    createAdmin: 'إنشاء حساب الإدارة', backupNow: 'نسخة احتياطية الآن', restore: 'استعادة نسخة',
    download: 'تنزيل', restoreCodeHint: 'أرسلنا رمز استعادة إلى بريدك الإلكتروني. أدخله هنا:',
    restoreWarn: 'الاستعادة تعيد كل الحسابات مع إجبارها على تغيير كلمة السر، وتنهي كل الجلسات.',
    subject: 'الموضوع', message: 'الرسالة', newTicket: 'تذكرة جديدة', open: 'مفتوح', closed: 'مغلق',
    shopAddress: 'عنوان المحل', gpsAge: 'آخر موقع منذ', remaining: 'المتبقي', call: 'اتصال',
    currentOrder: 'الطلب الحالي', deliveredCount: 'طلبات مُسلَّمة', amount: 'المبلغ',
    changePassword: 'تغيير كلمة السر', currentPassword: 'كلمة السر الحالية',
    twofaToggle: 'التحقق بخطوتين (الإدارة)', enabled: 'مفعّل', disabled: 'متوقف',
    priceEstimate: 'السعر التقديري (يُحسب نهائياً في الخادم)', km: 'كم',
    oranOnly: 'وهران فقط', needLogin: 'سجّل الدخول أولاً', wrongLogin: 'بريد أو كلمة سر خاطئة',
    pendingApproval: 'حسابك بانتظار موافقة الإدارة', chooseOnMap: 'اضغط على الخريطة لتحديد موقع الزبون',
    shopGps: 'موقع المحل الدقيق (GPS) — إلزامي داخل وهران', confirm: 'تأكيد',
    // ADMIN-PORT keys
    shop: 'المحل', orderDetail: 'تفاصيل الطلب', timeline: 'السجل', reason: 'السبب',
    rejectReason: 'سبب الرفض', rejectPrompt: 'سبب الرفض (يظهر للمحل)',
    viewDocs: 'عرض الوثائق', reassign: 'إعادة تعيين', adminCancel: 'إلغاء (الإدارة)',
    cancelReasonPrompt: 'سبب الإلغاء (يظهر للمحل والمندوب)',
    closeTicket: 'إغلاق التذكرة', markAllRead: 'تعليم الكل كمقروء', markRead: 'تعليم كمقروء',
    pricing: 'الأسعار', perKm: 'دج / كم', minDelivery: 'الحد الأدنى للتوصيل',
    deliveredAt: 'تم التسليم في', searchPlaceholder: 'بحث برقم الطلب أو هاتف الزبون…',
    prevPage: 'السابق', nextPage: 'التالي', page: 'الصفحة',
    pickCourier: 'اختر مندوباً', noCourier: 'لا يوجد مندوب متصل',
    confirmCancelOrder: 'تأكيد إلغاء هذا الطلب؟',
    totalRewards: 'مجموع المكافآت', firstWeekReward: 'مكافأة الأسبوع الأول',
    referralRewards: 'مكافآت الدعوة', createdAt: 'أُنشئ في', kind: 'النوع', at: 'التاريخ',
    note: 'ملاحظة', assignedTo: 'المندوب المعيّن', by: 'بواسطة', readOnly: 'عرض فقط — لا يمكن تغييره من هنا',
    accountReasonPrompt: 'السبب (يظهر للمستخدم ويُسجَّل)',
    // FINAL EXECUTION keys — courier documents (one labelled input each)
    docId: 'بطاقة التعريف الوطنية', docVehicle: 'صورة المركبة', docBag: 'صورة حقيبة التوصيل',
    docLicence: 'رخصة السياقة', docFaceFront: 'صورة الوجه — من الأمام', docFaceRight: 'صورة الوجه — من اليمين',
    docFaceLeft: 'صورة الوجه — من اليسار', docFaceUp: 'صورة الوجه — من الأعلى',
    docIdSelfie: 'صورة سيلفي وأنت تحمل بطاقة التعريف', docsMissing: 'وثائق ناقصة',
    docsHint: 'صورة لكل وثيقة (JPG/PNG/WebP، 5 MB كحد أقصى). كل الوثائق إلزامية.',
    // FINAL EXECUTION keys — settlement ledger
    settlements: 'التسويات المالية', paidToShops: 'دُفع للمحلات', remainingToShops: 'المتبقي للمحلات',
    feesKept: 'رسوم Blancoo المحصّلة', feesTotal: 'مجموع رسوم Blancoo',
    payShop: 'دفع للمحل', keepFee: 'تحصيل رسم Blancoo', recordPayment: 'تسجيل دفعة',
    settlementOps: 'سجل العمليات', noDiscrepancy: 'لا يوجد فرق — السجل مطابق للطلبات المسلَّمة',
    discrepancy: 'فرق مالي', missingSettlement: 'طلب مسلَّم بلا تسوية',
    // ADMIN REDESIGN (20 Dec 2026) — model chrome labels
    liveOps: 'تشغيل وهران — مباشر', dashTitle: 'تشغيل وهران اليوم',
    // ADMIN RESTYLE (21 Dec 2026) — Starloom dashboard (mockup v1) labels
    dashboard: 'لوحة التحكم', platformManager: 'مدير المنصة',
    greetMorning: 'صباح الخير', greetEvening: 'مساء الخير',
    dateChip: 'ولاية وهران · اليوم', recentOrders: 'أحدث الطلبات',
    recentOrdersSub: 'آخر 5 طلبات في وهران', metricOf: 'منها', metricOutOf: 'من أصل',
    feesTotalSub: 'المجموع حتى الآن — وهران', readyPickup: 'جاهز للاستلام',
    noOpenTickets: 'لا توجد تذاكر مفتوحة', allSupportHandled: 'كل طلبات الدعم تمت معالجتها',
    sectionsTitle: 'أقسام الإدارة — كل قسم لوحده', openSection: 'فتح القسم', more: 'المزيد',
    mapCouriers: 'خريطة المندوبين', currentOrders: 'الطلبات الحالية', profits: 'الأرباح',
    mapShops: 'خريطة المحلات', viewFullDetails: 'عرض التفاصيل الكاملة', listCouriers: 'المندوبون على الخريطة', listShops: 'المحلات على الخريطة',
    newShops: 'طلبات محلات جديدة', quickSupport: 'دعم سريع', people: 'المندوبون والمحلات',
    loginHero: 'إدارة توصيل وهران، من مكان واحد.',
    loginHeroSub: 'الطلبات والمحلات والمندوبون والمالية — واضحة، مرتبة، وسهلة المتابعة يوماً بيوم.',
    loginFoot: 'البيانات من الخادم المشترك Blancoo Hub — وهران فقط (26 بلدية).',
    // NOTES 21 DEC 2026 — admin (orders split, money, documents, invites, support special)
    shopOrders: 'طلبات المتاجر', courierOrders: 'طلبات المندوبين',
    moneyDetails: 'تفاصيل المبلغ', ourProfit: 'ربحنا (Blancoo)',
    profitPending: 'لم يُسجَّل بعد — الربح هو رسم التوصيل كاملاً ويُسجَّل تلقائياً عند التسليم',
    deleteOrder: 'حذف الطلب', confirmDeleteOrder: 'تأكيد حذف هذا الطلب نهائياً؟',
    // NOTES 24–29 (22 Dec 2026) — per-stage admin order control + admin-initiated support
    acceptForCourier: 'قبول نيابة عن المندوب',
    confirmArrivedShop: 'تأكيد الوصول إلى المحل',
    confirmPickedUp: 'تأكيد استلام الطلب',
    confirmArrivedCustomer: 'تأكيد الوصول إلى الزبون',
    // NOTE #30 (22 Dec 2026) — admin confirms delivery ONLY when the
    // courier took no photo (emergency fallback, arrived_customer only).
    confirmDeliveryNoPhoto: 'تأكيد التسليم (لا توجد صورة)',
    messageTo: 'مراسلة مندوب أو محل',
    chooseContact: 'اختر مندوباً أو محلاً',
    searchContacts: 'بحث بالاسم أو الهاتف…',
    noContactSelected: 'اختر مندوباً أو محلاً أولاً',
    requester: 'صاحب الطلب',
    whatTheyNeed: 'ماذا يحتاج',
    requestType: 'نوع الطلب',
    emptyMessage: 'اكتب رسالة أولاً',
    documentsCouriers: 'وثائق المندوبين', documentsShops: 'وثائق المحلات',
    descDocuments: 'وثائق المندوبين والمحلات لفتح الحساب.',
    inviteAdmin: 'دعوة إداري آخر', inviteEmail: 'بريد الإداري الجديد',
    inviteSent: 'تم إرسال الدعوة', inviteLink: 'رابط الدعوة', inviteRevoke: 'إلغاء الدعوة',
    inviteUsed: 'مستعملة', inviteExpired: 'منتهية', invitePending: 'بانتظار القبول',
    supportUrgent: 'الدعم — ردّ سريع!', supportUrgentSub: 'رسائل دعم مفتوحة تحتاج رداً فورياً — اضغط على تذكرة للرد عليها.',
    supportOpenCount: 'تذاكر مفتوحة', lastMessage: 'آخر رسالة',
    shopAmount: 'مبلغ المحل', deliveryAmount: 'مبلغ التوصيل',
    descNotif: 'تذاكر مفتوحة تحتاج انتباه الإدارة.',
    descMap: 'مواقع المندوبين من GPS حقيقي محفوظ في الخادم فقط.',
    descMapShops: 'مواقع المحلات المعتمدة في وهران.',
    descOrders: 'راجع الطلبات، اقبلها أو عيّن مندوباً.',
    descFinance: 'مبلغ المحل، مبلغ التوصيل، ومبلغ Blancoo.',
    descShops: 'راجع السجل التجاري قبل قبول محل جديد.',
    descSupport: 'رسائل دعم مفتوحة من المحلات والمندوبين.',
    descAccounts: 'قبول الحسابات ومتابعتها وتعليقها.',
    descRewards: 'مكافآت المندوبين: الأسبوع الأول والدعوة.',
    shopAlerts: 'تنبيهات المحلات', courierAlerts: 'تنبيهات المندوبين',
    shopAlertsSub: 'مشاكل تأتي من المحلات وطلباتها', courierAlertsSub: 'مشاكل تأتي من المندوبين في الطريق',
    problemOrder: 'مشكلة طلب', problemCustomer: 'مشكلة زبون',
    noShopAlerts: 'لا تنبيهات من المحلات الآن', noCourierAlerts: 'لا تنبيهات من المندوبين الآن',
    fromMerchant: 'من محل', fromCourier: 'من مندوب', assistant: 'المساعد', inboxTitle: 'الإشعارات الواردة',
    rabbitAlt: 'أرنب Blancoo',
    // NOTES 21 DEC 2026 — admin map (#6/#9): richer courier popup + route
    contactInfo: 'معلومات الاتصال', doingNow: 'ماذا يفعل الآن', noCurrentOrder: 'لا يوجد طلب حالي',
    orderStages: 'مراحل الطلب', stagePending: 'لم يتم بعد', declinedByCourier: 'رفضه المندوب',
    routeTitle: 'مسار الطلب', showRoute: 'عرض المسار على الخريطة', closeViewMap: 'إغلاق وعرض الخريطة',
    routeOnMap: 'المسار مرسوم على الخريطة — أغلق هذه النافذة لرؤيته',
    routeRoad: 'مسار الطريق (OSRM)', routeDirect: 'مسار مباشر — خدمة الطرق غير متوفرة، الخطوط مستقيمة بين النقاط',
    routeNoPoints: 'لا يمكن رسم المسار — موقع ناقص',
    shopPosition: 'موقع المحل', customerPosition: 'موقع الزبون', courierPosition: 'موقع المندوب',
    positionMissing: 'الموقع غير مسجّل بعد', clearRoute: 'مسح المسار',
    st_pending_admin: 'جديد', st_searching: 'جاه طلب', st_assigned: 'تم تعيين مندوب',
    st_arrived_shop: 'عند المحل', st_picked_up: 'استُلم', st_arrived_customer: 'عند الزبون',
    st_delivered: 'تم التسليم', st_rejected: 'رفضته الإدارة', st_cancelled: 'ملغى',
    st_pending: 'بانتظار القبول', st_approved: 'مقبول', st_active: 'مفعّل', st_suspended: 'معلّق',
    st_open: 'مفتوح', st_closed: 'مغلق', st_paid: 'مدفوع', st_partial: 'جزئي', st_unpaid: 'غير مدفوع',
    st_green: 'متصل', st_blue: 'في طلب', st_amber: 'GPS قديم', st_grey: 'غير متصل',
    // --- admin redesign 22 Dec 2026 (15 chosen layouts) ---
    revenueToday: 'إيرادات اليوم', newAlerts: 'تنبيهات جديدة',
    ofThem: 'منهم', inOrderNow: 'في طلب الآن', revenueSub: 'كل الطلبات — وهران',
    connectedCouriers: 'المندوبون المتصلون', connectedNow: 'متصلون الآن',
    inOrder: 'في طلب',
    latestTicket: 'آخر تذكرة دعم',
    newestFirst: 'الأحدث أولًا — خط زمني', todaySummary: 'ملخص اليوم', newOnes: 'جديدة',
    ordersPendingReview: 'طلبات بانتظار المراجعة', courierPendingReview: 'مندوب ينتظر المراجعة',
    supportTicket: 'تذكرة دعم', orderPendingReview: 'طلب يبحث عن مندوب',
    newCourierPending: 'مندوب جديد بانتظار المراجعة', assignedToOrder: 'تم تعيين المندوب للطلب',
    liveMapReal: 'خريطة حية — مواقع حقيقية فقط', location: 'الموقع',
    poiLayer: 'الأماكن القريبة (OSM)',
    zoneLayer: 'مناطق التوصيل',
    shopsInOran: 'محلات في وهران', shopList: 'قائمة المحلات',
    orderList: 'قائمة الطلبات', orderDetails: 'تفاصيل الطلب',
    selectOrder: 'اختر طلبًا من القائمة لعرض تفاصيله',
    payShops: 'الدفع للمحلات', payCouriers: 'الدفع للمندوبين',
    notPaidYet: 'لم يتم الدفع بعد', paid: 'تم الدفع', confirmPayment: 'تأكيد الدفع',
    details: 'تفاصيل', ordersRegister: 'سجل الطلبات',
    shopDues: 'مستحقات المحلات من الطلبات المسلّمة', courierDues: 'مستحقات المناديب من الطلبات المسلّمة',
    grandTotal: 'الإجمالي', rejectedNoAmount: 'طلب مرفوض — لا مبلغ', cash: 'نقدي',
    perShopBreakdown: 'التفاصيل حسب المحل',
    shopDetails: 'تفاصيل المحل', selectShop: 'اختر محلًا من القائمة لعرض تفاصيله',
    viewOrders: 'عرض الطلبات', registerNo: 'السجل التجاري',
    courierList: 'قائمة المناديب', courierFile: 'ملف المندوب',
    selectCourier: 'اختر مندوبًا من القائمة لعرض ملفه',
    acceptanceRate: 'نسبة القبول', noDocument: 'لا توجد وثيقة', trusted: 'موثوق',
    contacts: 'جهات الاتصال', tickets: 'التذاكر', chat: 'المحادثة',
    noOpenTicketsCol: 'لا توجد تذاكر مفتوحة أخرى',
    closedChat: 'محادثة مغلقة', openChat: 'محادثة مفتوحة',
    searchContact: 'ابحث عن مندوب أو محل…', writeMessage: 'اكتب رسالتك هنا…',
    firstMessage: 'أول رسالة',
    fromShop: 'من محل',
    noContacts: 'لا توجد جهات اتصال', noTickets: 'لا توجد تذاكر',
    selectTicket: 'اختر تذكرة من القائمة لعرض المحادثة',
    selectContact: 'اختر جهة اتصال لبدء محادثة',
    docsList: 'قائمة الوثائق', docViewer: 'عارض الوثائق',
    selectDoc: 'اختر محلًا من القائمة لعرض وثائقه',
    noDocUploaded: 'لا توجد وثيقة مرفوعة بعد',
    noDocYetShop: 'لم يرفع هذا المحل أي وثيقة حتى الآن — ستظهر الوثائق هنا فور رفعها',
    goToCouriersTab: 'انتقل إلى تبويب المندوبين لعرضها',
    rewardsSub: 'مكافأة الأسبوع الأول وإحالة صديق',
    oneRewardPerInviter: 'مكافأة واحدة لكل مندوب دعا صديقًا — بغض النظر عن عدد الأصدقاء', friendCode: 'كود الصديق',
    pricesSub: 'عدّل سعر التوصيل — التغييرات تسري على الطلبات الجديدة فقط',
    pricePerKm: 'السعر لكل كيلومتر (DA)', minFee: 'الحد الأدنى لرسوم التوصيل (DA)',
    livePreview: 'معاينة مباشرة', exampleDistance: 'مثال: مسافة 7.0 كم',
    deliveryFee: 'رسوم التوصيل', minApplies: 'يطبَّق الحد الأدنى',
    calculatedFromServer: 'من المسافة المقرّبة — من الخادم',
    exactDistanceDisabled: 'من المسافة الدقيقة (غير مفعّلة)',
    savePrices: 'حفظ الأسعار', pricesSaved: 'تم حفظ الأسعار',
    pricesSaveFailed: 'تعذّر حفظ الأسعار', pricesLoadFailed: 'تعذّر تحميل الأسعار الحالية',
    pricesEndpointMissing: 'خدمة الأسعار غير متاحة بعد — أعد المحاولة لاحقًا',
    currentPrices: 'الأسعار الحالية',
    pricesAffectNew: 'تغيير الأسعار يؤثر على الطلبات الجديدة فقط',
    invalidPrice: 'أدخل سعرًا صحيحًا (أكبر من 0)',
    invalidMinFee: 'أدخل حدًا أدنى صحيحًا (0 أو أكثر)',
    backupSub: 'نسخة احتياطية تلقائية كل يوم — وحالة النظام',
    backupAuto: 'يعمل تلقائياً',
    backupAutoDesc: 'نسخة احتياطية تلقائية كل يوم الساعة 03:14 (بتوقيت وسط أوروبا) على خادم Railway',
    lastBackup: 'آخر نسخة احتياطية', noBackupYet: 'لا توجد نسخة احتياطية بعد',
    dailyCycle: 'الدورة اليومية',
    stepStart: 'بدء النسخ الاحتياطي',
    stepStartDesc: 'يبدأ النظام النسخ الاحتياطي تلقائياً كل يوم الساعة 03:14',
    stepSave: 'حفظ النسخة على Railway', stepSaveDesc: 'تُحفظ النسخة الاحتياطية على خادم Railway',
    stepConfirm: 'تأكيد نجاح النسخ', stepConfirmDesc: 'يتحقق النظام من سلامة النسخة ويسجّل نجاحها',
    stepSecondCopy: 'نسخة ثانية خارج Railway',
    stepSecondCopyDesc: 'نسخة احتياطية ثانية خارج Railway — معلّقة',
    pending: 'معلّقة', done: 'تم',
    errorsSub: 'سجل أخطاء التطبيق — الحالة الحالية',
    noErrors: 'لا توجد أخطاء مسجلة',
    noErrorsDesc: 'لم يسجّل التطبيق أي خطأ حتى الآن — كل شيء يعمل بشكل سليم',
    errorTypes: 'أنواع الأخطاء المراقَبة',
    errTypeServer: 'أخطاء الخادم', errTypeServerDesc: 'أعطال في خادم Railway أو قاعدة البيانات',
    errTypeApp: 'أخطاء التطبيق', errTypeAppDesc: 'أعطال في تطبيق التاجر أو المندوب',
    errTypeNetwork: 'أخطاء الشبكة', errTypeNetworkDesc: 'انقطاع الاتصال أو فشل تحميل الخريطة',
    recordedErrors: 'الأخطاء المسجلة',
    auditSub: 'سجل إجراءات الإدارة — مجمّعة بالأيام',
    today: 'اليوم', yesterday: 'أمس', noAudit: 'لا توجد إجراءات مسجلة',
  },
  fr: {
    login: 'Connexion', email: 'E-mail', password: 'Mot de passe', name: 'Nom complet',
    phone: 'Téléphone', register: 'Créer un compte', forgot: 'Mot de passe oublié ?', logout: 'Déconnexion',
    // GOOGLE SIGN-IN (idea #32, 22 Dec 2026)
    googleSignIn: 'Se connecter avec Google', googleNoAccount: 'Aucun compte Blancoo avec cet e-mail Google — créez d’abord un compte',
    googleFailed: 'La connexion Google a échoué — réessayez',
    merchant: 'Boutique', courier: 'Livreur', admin: 'Administration',
    home: 'Accueil', orders: 'Commandes', newOrder: 'Nouvelle commande', wallet: 'Portefeuille', customers: 'Clients',
    notifications: 'Notifications', support: 'Support', account: 'Mon compte', map: 'Carte', shops: 'Boutiques',
    couriers: 'Livreurs', finance: 'Finances', accounts: 'Comptes', backups: 'Sauvegardes',
    errors: 'Erreurs', audit: 'Journal', stats: 'Chiffres', alerts: 'Alertes',
    todayOrders: 'Commandes du jour', deliveredToday: 'Livrées aujourd’hui', pendingOrders: 'En attente de révision', waitingOrders: 'En attente de livreur',
    pendingShops: 'Boutiques en attente', pendingCouriers: 'Livreurs en attente', onlineCouriers: 'Livreurs en ligne',
    blancooFees: 'Frais Blancoo', total: 'Total', food: 'Nourriture', delivery: 'Livraison',
    customer: 'Client', address: 'Adresse', commune: 'Commune', status: 'Statut', actions: 'Actions',
    approve: 'Accepter', reject: 'Refuser', suspend: 'Suspendre', activate: 'Activer', assign: 'Assigner',
    autoAssign: 'Assigner le plus proche', save: 'Enregistrer', cancel: 'Annuler', close: 'Fermer', send: 'Envoyer',
    back: 'Retour', search: 'Rechercher', all: 'Toutes', noData: 'Rien pour le moment', loadFailed: 'Échec du chargement — réessayer', noOnlineCouriers: 'Aucun livreur en ligne', gpsStale: 'ancien', retry: 'Réessayer',
    orderNum: 'N° de commande', deliveryCode: 'Code de livraison', distance: 'Distance', eta: 'Temps estimé',
    createOrder: 'Créer une livraison', customerName: 'Prénom du client', customerSurname: 'Nom du client',
    customerPhone: 'Téléphone du client', customerAddress: 'Adresse détaillée du client', foodPrice: 'Prix de la nourriture (DA)',
    items: 'Contenu de la commande', notes: 'Remarques', prep: 'Temps de préparation', prepNow: 'Prêt maintenant',
    submitOrder: 'Envoyer la commande', waitingReview: 'En attente de révision par Blancoo',
    emailVerified: 'E-mail vérifié', emailNotVerified: 'E-mail non vérifié',
    goOnline: 'Commencer le travail', goOffline: 'Arrêter le travail', gpsNeeded: 'Partagez votre GPS à Oran pour commencer',
    availableOrders: 'Commandes disponibles', myOrders: 'Mes commandes', rewards: 'Récompenses', accept: 'Accepter', decline: 'Refuser',
    arrivedShop: 'Arrivé à la boutique', pickedUp: 'Commande récupérée', arrivedCustomer: 'Arrivé chez le client',
    delivered: 'Commande livrée', enterCode: 'Entrez le code donné par le client', deliver: 'Confirmer la livraison',
    earnings: 'Gains', acceptance: 'Taux d’acceptation', firstWeek: 'Première semaine : 10 commandes = 1500 DA',
    referral: 'Parrainer un ami : 2000 DA', referralCode: 'Votre code de parrainage',
    tradeName: 'Nom commercial', shopName: 'Nom de la boutique', street: 'Rue', openHours: 'Horaires d’ouverture',
    registerNumber: 'N° du registre de commerce', registerDocument: 'Document du registre de commerce', registerDocumentMissing: 'Aucun document téléversé', specialty: 'Spécialité', vehicle: 'Véhicule', motorbike: 'Moto',
    car: 'Voiture', bicycle: 'Vélo', documents: 'Documents', twofa: 'Code de vérification (6 chiffres)',
    twofaHint: 'Un code a été envoyé à votre e-mail. Valable 30 minutes.',
    resetCode: 'Code de réinitialisation (6 chiffres)', newPassword: 'Nouveau mot de passe',
    setupTitle: 'Créer le compte administrateur', setupHint: 'Aucun compte admin. Créez le compte du propriétaire — mot de passe fort de 8 caractères minimum. La vérification en deux étapes est activée.',
    createAdmin: 'Créer le compte admin', backupNow: 'Sauvegarder maintenant', restore: 'Restaurer une sauvegarde',
    download: 'Télécharger', restoreCodeHint: 'Un code de restauration a été envoyé à votre e-mail. Entrez-le ici :',
    restoreWarn: 'La restauration recrée tous les comptes en forçant un changement de mot de passe et termine toutes les sessions.',
    subject: 'Sujet', message: 'Message', newTicket: 'Nouveau ticket', open: 'Ouvert', closed: 'Fermé',
    shopAddress: 'Adresse de la boutique', gpsAge: 'Dernière position il y a', remaining: 'Restant', call: 'Appeler',
    currentOrder: 'Commande en cours', deliveredCount: 'Commandes livrées', amount: 'Montant',
    changePassword: 'Changer le mot de passe', currentPassword: 'Mot de passe actuel',
    twofaToggle: 'Vérification en deux étapes (admin)', enabled: 'Activée', disabled: 'Désactivée',
    priceEstimate: 'Prix estimé (calcul final côté serveur)', km: 'km',
    oranOnly: 'Oran uniquement', needLogin: 'Connectez-vous d’abord', wrongLogin: 'E-mail ou mot de passe incorrect',
    pendingApproval: 'Votre compte attend l’approbation de l’admin', chooseOnMap: 'Cliquez sur la carte pour placer le client',
    shopGps: 'Position GPS exacte de la boutique — obligatoire à Oran', confirm: 'Confirmer',
    // ADMIN-PORT keys
    shop: 'Boutique', orderDetail: 'Détails de la commande', timeline: 'Historique', reason: 'Motif',
    rejectReason: 'Motif du refus', rejectPrompt: 'Motif du refus (visible par la boutique)',
    viewDocs: 'Voir les documents', reassign: 'Réassigner', adminCancel: 'Annuler (admin)',
    cancelReasonPrompt: 'Motif d’annulation (visible par la boutique et le livreur)',
    closeTicket: 'Fermer le ticket', markAllRead: 'Tout marquer lu', markRead: 'Marquer lu',
    pricing: 'Tarifs', perKm: 'DA / km', minDelivery: 'Minimum livraison',
    deliveredAt: 'Livré le', searchPlaceholder: 'N° de commande ou téléphone du client…',
    prevPage: 'Préc.', nextPage: 'Suiv.', page: 'Page',
    pickCourier: 'Choisir un livreur', noCourier: 'Aucun livreur en ligne',
    confirmCancelOrder: 'Confirmer l’annulation de cette commande ?',
    totalRewards: 'Total récompenses', firstWeekReward: 'Bonus première semaine',
    referralRewards: 'Bonus parrainage', createdAt: 'Créée le', kind: 'Type', at: 'Date',
    note: 'Note', assignedTo: 'Livreur assigné', by: 'par', readOnly: 'Lecture seule — non modifiable ici',
    accountReasonPrompt: 'Motif (visible par l’utilisateur et enregistré)',
    // FINAL EXECUTION keys — courier documents (one labelled input each)
    docId: 'Carte d’identité nationale', docVehicle: 'Photo du véhicule', docBag: 'Photo du sac de livraison',
    docLicence: 'Permis de conduire', docFaceFront: 'Visage — de face', docFaceRight: 'Visage — de droite',
    docFaceLeft: 'Visage — de gauche', docFaceUp: 'Visage — de dessus',
    docIdSelfie: 'Selfie tenant la carte d’identité', docsMissing: 'Documents manquants',
    docsHint: 'Une photo par document (JPG/PNG/WebP, max 5 Mo). Tous les documents sont obligatoires.',
    // FINAL EXECUTION keys — settlement ledger
    settlements: 'Règlements', paidToShops: 'Payé aux boutiques', remainingToShops: 'Reste aux boutiques',
    feesKept: 'Frais Blancoo encaissés', feesTotal: 'Total frais Blancoo',
    payShop: 'Payer la boutique', keepFee: 'Encaisser le frais Blancoo', recordPayment: 'Enregistrer un paiement',
    settlementOps: 'Journal des opérations', noDiscrepancy: 'Aucun écart — le registre correspond aux commandes livrées',
    discrepancy: 'Écart financier', missingSettlement: 'Commande livrée sans règlement',
    // ADMIN REDESIGN (20 Dec 2026) — model chrome labels
    liveOps: 'Oran — en direct', dashTitle: 'Oran aujourd’hui',
    // ADMIN RESTYLE (21 Dec 2026) — Starloom dashboard (mockup v1) labels
    dashboard: 'Tableau de bord', platformManager: 'Responsable de la plateforme',
    greetMorning: 'Bonjour', greetEvening: 'Bonsoir',
    dateChip: 'Wilaya d’Oran · Aujourd’hui', recentOrders: 'Dernières commandes',
    recentOrdersSub: 'Les 5 dernières commandes à Oran', metricOf: 'dont', metricOutOf: 'sur',
    feesTotalSub: 'Total à ce jour — Oran', readyPickup: 'Prêt à prendre une commande',
    noOpenTickets: 'Aucun ticket ouvert', allSupportHandled: 'Toutes les demandes ont été traitées',
    sectionsTitle: 'Sections de l’administration — chacune à part', openSection: 'Ouvrir la section', more: 'Plus',
    mapCouriers: 'Carte des livreurs', currentOrders: 'Commandes en cours', profits: 'Bénéfices',
    mapShops: 'Carte des boutiques', viewFullDetails: 'Voir tous les détails', listCouriers: 'Livreurs sur la carte', listShops: 'Boutiques sur la carte',
    newShops: 'Nouvelles boutiques', quickSupport: 'Support rapide', people: 'Livreurs et boutiques',
    loginHero: 'Gérez les livraisons d’Oran, depuis un seul endroit.',
    loginHeroSub: 'Commandes, boutiques, livreurs et finances — clairs, rangés et faciles à suivre jour après jour.',
    loginFoot: 'Données du serveur partagé Blancoo Hub — Oran uniquement (26 communes).',
    // NOTES 21 DEC 2026 — admin (orders split, money, documents, invites, support special)
    shopOrders: 'Commandes boutiques', courierOrders: 'Commandes livreurs',
    moneyDetails: 'Détails du montant', ourProfit: 'Notre bénéfice (Blancoo)',
    profitPending: 'Pas encore enregistré — le bénéfice est le frais de livraison complet, enregistré automatiquement à la livraison',
    deleteOrder: 'Supprimer la commande', confirmDeleteOrder: 'Confirmer la suppression définitive de cette commande ?',
    // NOTES 24–29 (22 Dec 2026) — per-stage admin order control + admin-initiated support
    acceptForCourier: 'Accepter pour le livreur',
    confirmArrivedShop: 'Confirmer l’arrivée à la boutique',
    confirmPickedUp: 'Confirmer la récupération',
    confirmArrivedCustomer: 'Confirmer l’arrivée chez le client',
    // NOTE #30 (22 Dec 2026) — admin confirms delivery ONLY when the
    // courier took no photo (emergency fallback, arrived_customer only).
    confirmDeliveryNoPhoto: 'Confirmer la livraison (sans photo)',
    messageTo: 'Écrire à un livreur ou une boutique',
    chooseContact: 'Choisir un livreur ou une boutique',
    searchContacts: 'Rechercher par nom ou téléphone…',
    noContactSelected: 'Choisissez d’abord un livreur ou une boutique',
    requester: 'Demandeur',
    whatTheyNeed: 'Ce qu’il faut',
    requestType: 'Type de demande',
    emptyMessage: 'Écrivez d’abord un message',
    documentsCouriers: 'Documents des livreurs', documentsShops: 'Documents des boutiques',
    descDocuments: 'Documents des livreurs et des boutiques pour l’ouverture de compte.',
    inviteAdmin: 'Inviter un autre admin', inviteEmail: 'E-mail du nouvel admin',
    inviteSent: 'Invitation envoyée', inviteLink: 'Lien d’invitation', inviteRevoke: 'Révoquer l’invitation',
    inviteUsed: 'Utilisée', inviteExpired: 'Expirée', invitePending: 'En attente',
    supportUrgent: 'Support — réponse rapide !', supportUrgentSub: 'Messages de support ouverts qui demandent une réponse immédiate — touchez un ticket pour répondre.',
    supportOpenCount: 'tickets ouverts', lastMessage: 'Dernier message',
    shopAmount: 'Montant boutique', deliveryAmount: 'Montant livraison',
    descNotif: 'Tickets ouverts qui demandent l’attention de l’admin.',
    descMap: 'Positions des livreurs, GPS réel enregistré sur le serveur uniquement.',
    descMapShops: 'Positions des boutiques approuvées à Oran.',
    descOrders: 'Vérifiez les commandes, acceptez ou assignez un livreur.',
    descFinance: 'Montant boutique, montant livraison et montant Blancoo.',
    descShops: 'Vérifiez le registre de commerce avant d’accepter une boutique.',
    descSupport: 'Messages de support ouverts des boutiques et livreurs.',
    descAccounts: 'Accepter, suivre et suspendre les comptes.',
    descRewards: 'Récompenses des livreurs : première semaine et parrainage.',
    shopAlerts: 'Alertes des commerces', courierAlerts: 'Alertes des livreurs',
    shopAlertsSub: 'Problèmes venant des commerces et de leurs commandes', courierAlertsSub: 'Problèmes venant des livreurs en route',
    problemOrder: 'Problème de commande', problemCustomer: 'Problème de client',
    noShopAlerts: 'Aucune alerte des commerces', noCourierAlerts: 'Aucune alerte des livreurs',
    fromMerchant: 'De la boutique', fromCourier: 'Du livreur', assistant: 'Assistant', inboxTitle: 'Notifications reçues',
    rabbitAlt: 'Lapin Blancoo',
    // NOTES 21 DEC 2026 — admin map (#6/#9): richer courier popup + route
    contactInfo: 'Coordonnées', doingNow: 'En ce moment', noCurrentOrder: 'Aucune commande en cours',
    orderStages: 'Étapes de la commande', stagePending: 'Pas encore', declinedByCourier: 'Refusée par le livreur',
    routeTitle: 'Itinéraire de la commande', showRoute: 'Voir l’itinéraire sur la carte', closeViewMap: 'Fermer et voir la carte',
    routeOnMap: 'Itinéraire tracé sur la carte — fermez cette fenêtre pour le voir',
    routeRoad: 'Itinéraire routier (OSRM)', routeDirect: 'Itinéraire direct — service routier indisponible, lignes droites entre les points',
    routeNoPoints: 'Impossible de tracer l’itinéraire — position manquante',
    shopPosition: 'Position de la boutique', customerPosition: 'Position du client', courierPosition: 'Position du livreur',
    positionMissing: 'Position non enregistrée', clearRoute: 'Effacer l’itinéraire',
    st_pending_admin: 'Nouvelle', st_searching: 'Recherche livreur', st_assigned: 'Livreur assigné',
    st_arrived_shop: 'Chez la boutique', st_picked_up: 'Récupérée', st_arrived_customer: 'Chez le client',
    st_delivered: 'Livrée', st_rejected: 'Refusée par l’admin', st_cancelled: 'Annulée',
    st_pending: 'En attente', st_approved: 'Approuvée', st_active: 'Actif', st_suspended: 'Suspendu',
    st_open: 'Ouvert', st_closed: 'Fermé', st_paid: 'Payée', st_partial: 'Partielle', st_unpaid: 'Non payée',
    st_green: 'En ligne', st_blue: 'En course', st_amber: 'GPS ancien', st_grey: 'Hors ligne',
    // --- admin redesign 22 Dec 2026 (15 chosen layouts) ---
    revenueToday: 'Revenus du jour', newAlerts: 'Nouvelles alertes',
    ofThem: 'dont', inOrderNow: 'En course actuellement', revenueSub: 'Toutes les commandes — Oran',
    connectedCouriers: 'Livreurs en ligne', connectedNow: 'en ligne',
    inOrder: 'En course',
    latestTicket: 'Dernier ticket de support',
    newestFirst: 'Les plus récentes d’abord — chronologie', todaySummary: 'Résumé du jour', newOnes: 'nouvelles',
    ordersPendingReview: 'Commandes en attente de révision', courierPendingReview: 'Livreur en attente de révision',
    supportTicket: 'Ticket de support', orderPendingReview: 'Commande en recherche de livreur',
    newCourierPending: 'Nouveau livreur en attente de révision', assignedToOrder: 'Livreur assigné à la commande',
    liveMapReal: 'Carte en direct — positions réelles uniquement', location: 'Position',
    poiLayer: 'Lieux proches (OSM)',
    zoneLayer: 'Zones de livraison',
    shopsInOran: 'boutiques à Oran', shopList: 'Liste des boutiques',
    orderList: 'Liste des commandes', orderDetails: 'Détails de la commande',
    selectOrder: 'Sélectionnez une commande dans la liste pour voir ses détails',
    payShops: 'Paiement aux boutiques', payCouriers: 'Paiement aux livreurs',
    notPaidYet: 'Pas encore payé', paid: 'Payé', confirmPayment: 'Confirmer le paiement',
    details: 'Détails', ordersRegister: 'Registre des commandes',
    shopDues: 'Sommes dues aux boutiques pour les commandes livrées', courierDues: 'Sommes dues aux livreurs pour les commandes livrées',
    grandTotal: 'Total général', rejectedNoAmount: 'Commande rejetée — aucun montant', cash: 'Espèces',
    perShopBreakdown: 'Détail par boutique',
    shopDetails: 'Détails de la boutique', selectShop: 'Sélectionnez une boutique dans la liste pour voir ses détails',
    viewOrders: 'Voir les commandes', registerNo: 'Registre de commerce',
    courierList: 'Liste des livreurs', courierFile: 'Dossier du livreur',
    selectCourier: 'Sélectionnez un livreur dans la liste pour voir son dossier',
    acceptanceRate: 'Taux d’acceptation', noDocument: 'Aucun document', trusted: 'Fiable',
    contacts: 'Contacts', tickets: 'Tickets', chat: 'Conversation',
    noOpenTicketsCol: 'Aucun autre ticket ouvert',
    closedChat: 'Conversation clôturée', openChat: 'Conversation ouverte',
    searchContact: 'Rechercher un livreur ou une boutique…', writeMessage: 'Écrivez votre message ici…',
    firstMessage: 'Premier message',
    fromShop: 'De la part d’une boutique',
    noContacts: 'Aucun contact', noTickets: 'Aucun ticket',
    selectTicket: 'Sélectionnez un ticket pour voir la conversation',
    selectContact: 'Sélectionnez un contact pour démarrer une conversation',
    docsList: 'Liste des documents', docViewer: 'Visionneuse de documents',
    selectDoc: 'Sélectionnez une boutique dans la liste pour voir ses documents',
    noDocUploaded: 'Aucun document téléversé pour le moment',
    noDocYetShop: 'Cette boutique n’a encore téléversé aucun document — ils apparaîtront ici dès leur envoi',
    goToCouriersTab: 'Allez à l’onglet des livreurs pour les voir',
    rewardsSub: 'Récompense de la première semaine et parrainage d’un ami',
    oneRewardPerInviter: 'Une seule récompense par livreur ayant parrainé un ami — quel que soit le nombre d’amis', friendCode: 'Code ami',
    pricesSub: 'Modifiez le tarif de livraison — les changements ne s’appliquent qu’aux nouvelles commandes',
    pricePerKm: 'Prix par kilomètre (DA)', minFee: 'Frais minimum de livraison (DA)',
    livePreview: 'Aperçu en direct', exampleDistance: 'Exemple : distance de 7,0 km',
    deliveryFee: 'Frais de livraison', minApplies: 'Minimum appliqué',
    calculatedFromServer: 'À partir de la distance arrondie — côté serveur',
    exactDistanceDisabled: 'À partir de la distance exacte (non activée)',
    savePrices: 'Enregistrer les tarifs', pricesSaved: 'Tarifs enregistrés',
    pricesSaveFailed: 'Échec de l’enregistrement des tarifs', pricesLoadFailed: 'Impossible de charger les tarifs actuels',
    pricesEndpointMissing: 'Le service des tarifs n’est pas encore disponible — réessayez plus tard',
    currentPrices: 'Tarifs actuels',
    pricesAffectNew: 'La modification des tarifs ne concerne que les nouvelles commandes',
    invalidPrice: 'Saisissez un tarif valide (supérieur à 0)',
    invalidMinFee: 'Saisissez un minimum valide (0 ou plus)',
    backupSub: 'Sauvegarde automatique quotidienne — état du système',
    backupAuto: 'Fonctionne automatiquement',
    backupAutoDesc: 'Sauvegarde automatique chaque jour à 03:14 (heure d’Europe centrale) sur le serveur Railway',
    lastBackup: 'Dernière sauvegarde', noBackupYet: 'Aucune sauvegarde pour le moment',
    dailyCycle: 'Cycle quotidien',
    stepStart: 'Début de la sauvegarde',
    stepStartDesc: 'Le système lance la sauvegarde automatiquement chaque jour à 03:14',
    stepSave: 'Enregistrement de la copie sur Railway', stepSaveDesc: 'La copie est enregistrée sur le serveur Railway',
    stepConfirm: 'Confirmation de la réussite', stepConfirmDesc: 'Le système vérifie l’intégrité de la copie et enregistre sa réussite',
    stepSecondCopy: 'Deuxième copie hors Railway',
    stepSecondCopyDesc: 'Deuxième copie hors Railway — en attente',
    pending: 'En attente', done: 'Terminé',
    errorsSub: 'Journal des erreurs de l’application — état actuel',
    noErrors: 'Aucune erreur enregistrée',
    noErrorsDesc: 'L’application n’a enregistré aucune erreur pour le moment — tout fonctionne correctement',
    errorTypes: 'Types d’erreurs surveillés',
    errTypeServer: 'Erreurs du serveur', errTypeServerDesc: 'Pannes du serveur Railway ou de la base de données',
    errTypeApp: 'Erreurs de l’application', errTypeAppDesc: 'Pannes de l’application marchand ou livreur',
    errTypeNetwork: 'Erreurs réseau', errTypeNetworkDesc: 'Perte de connexion ou échec du chargement de la carte',
    recordedErrors: 'Erreurs enregistrées',
    auditSub: 'Journal des actions de l’administration — groupées par jour',
    today: 'Aujourd’hui', yesterday: 'Hier', noAudit: 'Aucune action enregistrée',
  },
};
const t = (k) => (T[LANG] && T[LANG][k]) || T.ar[k] || k;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n || 0).toLocaleString('fr-FR') + ' DA';

// CSP-safe action attributes (CSP blocks inline onclick): data-action names
// the handler, data-args carries JSON-encoded args.
const act = (name, ...args) => args.length
  ? `data-action="${name}" data-args='${JSON.stringify(args).replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/</g, '&lt;')}'`
  : `data-action="${name}"`;
const dt = (ms) => new Date(ms).toLocaleString(LANG === 'ar' ? 'ar-DZ' : 'fr-FR');
// FINAL EXECUTION (20 Dec 2026): the 9 document kinds the server requires
// at courier registration (src/api.js, /api/register). The old form had ONE
// multi-file input and mapped files to kinds BY POSITION — pick 8 files, or
// pick them in the wrong order, and the server answered 400
// MISSING_DOCUMENT. Each kind now has its own labelled input, so the file
// the user attaches is always sent under the right kind. 'licence' is not
// required for a bicycle (the server only needs 8 kinds then).
const DOC_KINDS = [['id', 'docId'], ['vehicle_photo', 'docVehicle'], ['bag_photo', 'docBag'], ['licence', 'docLicence'], ['face_front', 'docFaceFront'], ['face_right', 'docFaceRight'], ['face_left', 'docFaceLeft'], ['face_up', 'docFaceUp'], ['id_selfie', 'docIdSelfie']];
// Chunked base64 (the old one-shot btoa(...spread) throws RangeError on a
// multi-MB phone photo: the spread of a 5 MB Uint8Array blows the stack).
async function fileToB64(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(bin);
}
// ADMIN REDESIGN (20 Dec 2026): model badge system — pill + 6px dot.
// Statuses are labelled in the UI language (st_* i18n keys); a status with
// no label falls back to its raw code, never to an invented label.
const STATUS_BADGE = {
  pending_admin: 'b-new', searching: 'b-assigned', assigned: 'b-assigned',
  arrived_shop: 'b-picked', picked_up: 'b-picked', arrived_customer: 'b-delivering',
  delivered: 'b-delivered', rejected: 'b-rejected', cancelled: 'b-cancelled',
  pending: 'b-delivering', approved: 'b-delivered', active: 'b-delivered',
  suspended: 'b-rejected', open: 'b-delivering', closed: 'b-cancelled',
  paid: 'b-delivered', partial: 'b-delivering', unpaid: 'b-new',
  green: 'b-delivered', blue: 'b-assigned', amber: 'b-delivering', grey: 'b-cancelled',
};
const pill = (s) => {
  const label = (T[LANG] && T[LANG]['st_' + s]) || T.ar['st_' + s] || s;
  return `<span class="badge ${STATUS_BADGE[s] || 'b-cancelled'}">${esc(label)}</span>`;
};

// ---- API helper (sends CSRF token on state-changing calls) ----
async function api(path, method = 'GET', body = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (ME?.user?.csrf && method !== 'GET') headers['x-csrf-token'] = ME.user.csrf;
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : null });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || ('HTTP ' + res.status));
  return data;
}
async function loadMe() {
  try { const d = await api('/api/me'); ME = d; return true; }
  catch { ME = null; return false; }
}
function setLang(l) { LANG = l; localStorage.setItem('blancoo-lang', l); document.documentElement.lang = l; document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr'; render(); }
$('#lang').value = LANG;
$('#lang').onchange = (e) => setLang(e.target.value);
$('#logout-btn').onclick = async () => { await api('/api/logout', 'POST'); ME = null; render(); };
// ADMIN REDESIGN (20 Dec 2026): top-bar search wires into the EXISTING
// admin orders search (order number / customer phone only — the same
// capability as the orders view). The box is shown for the admin role
// only (see render()); other roles never see a dead control.
$('#top-search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!ME || ME.user.role !== 'admin') return;
  ADMIN_ORDERS.search = $('#top-search').value.trim();
  ADMIN_ORDERS.page = 1;
  go('orders');
});
// ADMIN FIXES-1: some mobile keyboards do not fire form submit on Enter
// when the only control is a search input; the keydown path guarantees
// Enter runs the same search exactly once (requestSubmit fires the submit
// listener above; preventDefault stops the native implicit submission, so
// it cannot run twice).
$('#top-search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('#top-search-form').requestSubmit(); }
});
// ADMIN REDESIGN: nav pill counts — real stats/alerts only, filled by
// render()'s fire-and-forget fetch. A count with no data yet stays hidden;
// nothing is ever invented. toggleMore opens the المزيد overflow menu.
const NAV_COUNTS = {};
window.toggleMore = () => { const p = $('#more-pop'); if (p) p.hidden = !p.hidden; };
// ADMIN FEATURES-1: a tap on the login rabbit makes one bigger hop. The
// class is removed on animationend (delegated listener near the bottom
// of this file, so it survives the login view being re-rendered).
window.rabbitHop = () => {
  const r = $('.login-rabbit');
  if (!r) return;
  r.classList.remove('hop-big');
  void r.offsetWidth; // restart the animation
  r.classList.add('hop-big');
};
function updateNavCounts(stats, alerts) {
  if (stats) {
    NAV_COUNTS.map = stats.couriersOnline;
    // 25 Dec 2026 (auto-dispatch): the badge counts orders waiting for
    // a courier (broadcast 'searching') plus legacy 'pending_admin'.
    NAV_COUNTS.orders = (stats.searchingOrders || 0) + (stats.pendingOrders || 0);
    NAV_COUNTS.shops = stats.shopsPending;
  }
  if (alerts) { NAV_COUNTS.notif = alerts.tickets.length; NAV_COUNTS.support = alerts.tickets.length; }
  for (const [k, v] of Object.entries(NAV_COUNTS)) {
    const el = document.querySelector(`[data-nav-count="${k}"]`);
    if (!el) continue;
    el.textContent = v;
    el.hidden = !v;
  }
  const bell = $('#bell-count');
  if (bell && NAV_COUNTS.notif != null) { bell.textContent = NAV_COUNTS.notif; bell.hidden = !NAV_COUNTS.notif; }
  // NOTES 21 DEC 2026 (#20): the support nav item PULSES while tickets
  // are open, so the admin sees at a glance that a reply is needed.
  // ADMIN RESTYLE (21 Dec 2026): the nav item is the sidebar .nav-item now
  // (the old top-bar .tb-item is kept for merchant/courier only).
  const supportPill = document.querySelector('[data-nav-count="support"]');
  if (supportPill && supportPill.closest) {
    const btn = supportPill.closest('.nav-item') || supportPill.closest('.tb-item');
    if (btn) btn.classList.toggle('support-hot', (NAV_COUNTS.support || 0) > 0);
  }
}
function refreshTopNav() {
  if (!ME) return;
  if (ME.user.role === 'admin') adminNav();
  else if (ME.user.role === 'merchant') merchantNav();
  else courierNav();
}
// ADMIN RESTYLE (21 Dec 2026): Starloom shell — the admin gets the sidebar
// layout (body.admin-mode) and the top-bar pill nav is hidden for the admin
// only; merchant/courier keep the top-bar nav. Called from render() once
// the role is known, and with false on the login screen.
function setAdminChrome(on) {
  document.body.classList.toggle('admin-mode', on);
  document.body.classList.remove('nav-open');
  document.body.classList.remove('list-open');
  const sb = $('#admin-sidebar');
  if (sb) sb.hidden = !on;
  const tn = $('#topnav');
  if (tn) tn.style.display = on ? 'none' : '';
}
// NAV DRAWER (22 Dec 2026): on phones (≤640px) the admin sidebar is a
// slide-in drawer from the right, hidden by default behind the ☰ button
// in the top bar (see style.css). Desktop keeps the fixed sidebar — the
// button only shows at ≤640px in admin mode. Tapping outside (the
// scrim), the ✕ in the drawer, a nav item, or Escape closes it. The nav
// items themselves still navigate through the existing global
// data-action delegate; this only closes the drawer after the tap.
function setNavDrawer(open) {
  document.body.classList.toggle('nav-open', open);
  // LIST DRAWER (22 Dec 2026): the two drawers never open together —
  // opening the nav closes the list, and vice versa (see setListDrawer).
  if (open) document.body.classList.remove('list-open');
}
function wireNavDrawer() {
  const btn = $('#nav-drawer-btn');
  if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); setNavDrawer(!document.body.classList.contains('nav-open')); });
  const scrim = $('#nav-scrim');
  if (scrim) scrim.addEventListener('click', () => setNavDrawer(false));
  const close = $('#nav-drawer-close');
  if (close) close.addEventListener('click', () => setNavDrawer(false));
  const nav = $('#sidebar-nav');
  if (nav) nav.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('.nav-item')) setNavDrawer(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setNavDrawer(false); });
}
wireNavDrawer();
// LIST DRAWER (22 Dec 2026): on phones (≤640px) the section's side list
// (.map-side on the two map pages, .ld-list on orders/shops/couriers/
// documents, .supp-contacts on support) is a slide-in drawer from the
// LEFT, hidden by default behind the list button in the top bar (see
// style.css) — mirror of the nav drawer on the right. Desktop and
// 641–900px keep the side-by-side lists. Tapping outside (the shared
// scrim), Escape, the button again, or a list row closes it; pagination
// buttons in the orders list are NOT rows, so paging keeps it open.
// The button shows only on sections that have a list, labelled with the
// list's name (المندوبون / المحلات / الطلبات / ...). Selecting a row
// still runs through the existing global data-action delegate; this only
// closes the drawer after the tap.
const LIST_DRAWER_LABELS = { map: 'couriers', shopsMap: 'shops', orders: 'orders', shops: 'shops', couriers: 'couriers', support: 'contacts', documents: 'documents' };
function setListDrawer(open) {
  document.body.classList.toggle('list-open', open);
  if (open) document.body.classList.remove('nav-open');
}
function updateListDrawerBtn() {
  const btn = $('#list-drawer-btn');
  if (!btn) return;
  const key = ME && ME.user && ME.user.role === 'admin' ? LIST_DRAWER_LABELS[VIEW] : null;
  const label = $('#list-drawer-label');
  if (label && key) label.textContent = t(key);
  btn.hidden = !key;
  if (!key) document.body.classList.remove('list-open');
}
function wireListDrawer() {
  const btn = $('#list-drawer-btn');
  if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); setListDrawer(!document.body.classList.contains('list-open')); });
  const scrim = $('#nav-scrim');
  if (scrim) scrim.addEventListener('click', () => setListDrawer(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setListDrawer(false); });
  document.addEventListener('click', (e) => {
    const row = e.target && e.target.closest ? e.target.closest('.map-side .sel-row, .map-side #map-courier-panel button, .ld-list .sel-row, .supp-contacts .contact-row') : null;
    if (row) setListDrawer(false);
  });
}
wireListDrawer();
document.documentElement.lang = LANG;
document.documentElement.dir = LANG === 'ar' ? 'rtl' : 'ltr';

// ---- maps (Leaflet; tile source from /api/map-tiles.js, CARTO when a key
// is configured, OpenStreetMap fallback — see public/index.html) ----
let mapObj = null;
function initMap(elId, center = [35.6969, -0.6331], zoom = 12) {
  if (typeof L === 'undefined') { document.getElementById(elId).innerHTML = '<p class="muted">Map unavailable offline.</p>'; return null; }
  const m = L.map(elId).setView(center, zoom);
  const tiles = window.BLANC00_TILES || { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZoom: 19, attribution: '© OpenStreetMap' };
  L.tileLayer(tiles.url, { maxZoom: tiles.maxZoom || 19, subdomains: 'abcd', attribution: tiles.attribution || '© OpenStreetMap' }).addTo(m);
  return m;
}
function gpsNow() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('no-geolocation'));
    navigator.geolocation.getCurrentPosition(p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), reject, { enableHighAccuracy: true, timeout: 15000 });
  });
}

function showMsg(id, text, ok = false) {
  const el = $(id); if (!el) return;
  el.innerHTML = `<div class="${ok ? 'okmsg' : 'error'}">${esc(text)}</div>`;
}

// ================= AUTH VIEWS =================
// ADMIN FEATURES-1 (20 Dec 2026): interactive rabbit on the login screen.
// A SEPARATE small rabbit element — the hero image keeps its own baked-in
// rabbit untouched (never cut out of the hero: it smears). mascot.webp
// (running rabbit, red B bag, 31 KB) from the merchant app assets, embedded
// as a data URI so it pushes through the text-only github flow (binary
// files are rejected by it). CSP img-src allows data:.
const RABBIT_IMG = 'data:image/webp;base64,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';
function authView() {
  $('#logout-btn').style.display = 'none';
  $('#brand-sub').textContent = 'BLANCOO';
  $('#brand-live').style.display = 'none';
  $('#top-search-form').style.display = 'none';
  $('#bell-btn').style.display = 'none';
  $('#topnav').innerHTML = '';
  document.body.classList.add('login-page');
  // ADMIN REDESIGN: model login — full-screen hero image + centred white
  // card. Only markup/classes change: the login / register / setup / 2FA
  // flow below is byte-identical in behaviour.
  app.innerHTML = `
  <section class="login-view">
    <img class="login-bg" src="/blancoo-admin-hero.webp" alt="Blancoo — Oran">
    <div class="login-shade" aria-hidden="true"></div>
    <div class="login-center"><div class="login-card">
      <div class="wordmark" dir="ltr"><span class="speed" aria-hidden="true"><i></i><i></i><i></i></span>Blancoo</div>
      <div class="admin-sub" dir="ltr">ADMINISTRATION</div>
      <h1>${t('loginHero')}</h1>
      <p class="hero-sub">${t('loginHeroSub')}</p>
      <div class="tabs">
        <button class="on" id="tab-login">${t('login')}</button>
        <button id="tab-register">${t('register')}</button>
        <button id="tab-setup" style="display:none">${t('setupTitle')}</button>
      </div>
      <div id="auth-msg"></div>
      <div id="auth-body"></div>
      <div class="login-foot">${t('loginFoot')}</div>
    </div></div>
    <button type="button" class="login-rabbit" ${act('rabbitHop')} aria-label="${t('rabbitAlt')}"><img src="${RABBIT_IMG}" alt="${t('rabbitAlt')}"></button>
  </section>`;
  api('/api/setup-needed').then(d => { if (d.needed) $('#tab-setup').style.display = ''; }).catch(() => {});
  $('#tab-login').onclick = () => { $$('.tabs button').forEach(b => b.classList.remove('on')); $('#tab-login').classList.add('on'); loginForm(); };
  $('#tab-register').onclick = () => { $$('.tabs button').forEach(b => b.classList.remove('on')); $('#tab-register').classList.add('on'); registerForm(); };
  $('#tab-setup').onclick = () => { $$('.tabs button').forEach(b => b.classList.remove('on')); $('#tab-setup').classList.add('on'); setupForm(); };
  loginForm();
}
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

function loginForm() {
  $('#auth-body').innerHTML = `
    <form id="f-login">
      <label>${t('email')}</label><input name="email" type="email" required>
      <label>${t('password')}</label><input name="password" type="password" required>
      <div id="captcha-box"></div>
      <button class="btn block" style="margin-top:14px">${t('login')}</button>
    </form>
    <p style="margin-top:10px"><a href="#" id="forgot-link">${t('forgot')}</a></p>
    <div id="google-row" style="display:none;margin-top:14px">
      <button type="button" class="btn ghost block" id="google-btn">${t('googleSignIn')}</button>
    </div>
    <div id="twofa-box"></div>`;
  $('#forgot-link').onclick = (e) => { e.preventDefault(); resetForm(); };
  // GOOGLE SIGN-IN (idea #32, 22 Dec 2026): the button is an ADDED row
  // only — nothing else on the login screen moves or changes. It is
  // shown only when the server says Google sign-in is configured, so
  // there is never a fake button. The label follows the current language
  // through t() (Arabic / French), never hard-coded.
  api('/api/auth/google/enabled').then(d => { if (d.enabled) { const row = $('#google-row'); if (row) row.style.display = ''; } }).catch(() => {});
  $('#google-btn').onclick = () => { location.href = '/api/auth/google/start?app=admin'; };
  // Return from Google: ?google_code= completes the login,
  // ?twofaId= opens the existing 2FA screen, ?google_error= shows a
  // localized message. The query is stripped at once so a refresh never
  // replays the code.
  const qp = new URLSearchParams(location.search);
  const gCode = qp.get('google_code');
  const gErr = qp.get('google_error');
  const gTwofa = qp.get('twofaId');
  if (gCode || gErr || gTwofa) {
    history.replaceState(null, '', location.pathname);
    if (gCode) {
      api('/api/auth/google/complete', 'POST', { code: gCode }).then(async () => { await loadMe(); render(); }).catch(e => showMsg('#auth-msg', e.message));
    } else if (gTwofa) {
      twofaForm(gTwofa);
    } else if (gErr === 'no_account') {
      showMsg('#auth-msg', t('googleNoAccount'));
    } else {
      showMsg('#auth-msg', t('googleFailed'));
    }
  }
  $('#f-login').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const loginBody = { email: f.get('email'), password: f.get('password') };
      // The CAPTCHA box is injected by loadCaptcha() after a CAPTCHA
      // challenge, but its fields were never sent: the server then kept
      // answering CAPTCHA_REQUIRED forever. Send them when present.
      if (f.get('captchaId')) { loginBody.captchaId = f.get('captchaId'); loginBody.captchaAnswer = f.get('captchaAnswer'); }
      const d = await api('/api/login', 'POST', loginBody);
      if (d.need2fa) return twofaForm(d.twofaId);
      await loadMe(); render();
    } catch (err) {
      if (String(err.message).includes('CAPTCHA')) return loadCaptcha('#captcha-box', '#f-login');
      showMsg('#auth-msg', err.message);
    }
  };
}
async function loadCaptcha(boxSel, formSel) {
  const c = await api('/api/captcha');
  $(boxSel).innerHTML = `<label>CAPTCHA</label><img src="${c.image}" alt="captcha"><input name="captchaAnswer" inputmode="numeric" placeholder="?" required><input type="hidden" name="captchaId" value="${c.id}">`;
}
function twofaForm(twofaId) {
  $('#twofa-box').innerHTML = `
    <div class="card" style="margin-top:12px"><p>${t('twofaHint')}</p>
    <label>${t('twofa')}</label><input id="twofa-code" inputmode="numeric" maxlength="6">
    <button class="btn block" id="twofa-go" style="margin-top:10px">${t('confirm')}</button></div>`;
  $('#twofa-go').onclick = async () => {
    try { await api('/api/login/2fa', 'POST', { twofaId, code: $('#twofa-code').value }); await loadMe(); render(); }
    catch (e) { showMsg('#auth-msg', e.message); }
  };
}
function resetForm() {
  $('#auth-body').innerHTML = `
    <form id="f-reset">
      <label>${t('email')}</label><input name="email" type="email" required>
      <button class="btn block" style="margin-top:14px">${t('send')}</button>
    </form>
    <form id="f-reset2" style="margin-top:14px">
      <label>${t('email')}</label><input name="email" type="email" required>
      <label>${t('resetCode')}</label><input name="code" inputmode="numeric" maxlength="6" required>
      <label>${t('newPassword')}</label><input name="newPassword" type="password" required minlength="8">
      <button class="btn block" style="margin-top:14px">${t('save')}</button>
    </form>`;
  $('#f-reset').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/request-reset', 'POST', { email: new FormData(e.target).get('email') }); showMsg('#auth-msg', 'OK', true); } catch (err) { showMsg('#auth-msg', err.message); } };
  $('#f-reset2').onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); try { await api('/api/reset-password', 'POST', { email: f.get('email'), code: f.get('code'), newPassword: f.get('newPassword') }); showMsg('#auth-msg', 'OK — ' + t('login'), true); } catch (err) { showMsg('#auth-msg', err.message); } };
}
function setupForm() {
  $('#auth-body').innerHTML = `<p class="muted">${t('setupHint')}</p>
    <form id="f-setup">
      <label>${t('email')}</label><input name="email" type="email" required>
      <label>${t('name')}</label><input name="name" required>
      <label>${t('password')}</label><input name="password" type="password" required minlength="8">
      <button class="btn block" style="margin-top:14px">${t('createAdmin')}</button>
    </form>`;
  $('#f-setup').onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); try { await api('/api/setup-admin', 'POST', { email: f.get('email'), name: f.get('name'), password: f.get('password') }); showMsg('#auth-msg', 'OK — ' + t('login'), true); loginForm(); } catch (err) { showMsg('#auth-msg', err.message); } };
}
function registerForm() {
  $('#auth-body').innerHTML = `
    <form id="f-reg">
      <label>${t('register')} — ${t('merchant')} / ${t('courier')}</label>
      <select name="role"><option value="merchant">${t('merchant')}</option><option value="courier">${t('courier')}</option></select>
      <label>${t('name')}</label><input name="name" required>
      <label>${t('email')}</label><input name="email" type="email" required>
      <label>${t('phone')}</label><input name="phone" required>
      <label>${t('password')}</label><input name="password" type="password" required minlength="8">
      <div id="reg-extra"></div>
      <div id="captcha-box"></div>
      <button class="btn block" style="margin-top:14px">${t('register')}</button>
    </form>
    <p class="muted" style="margin-top:8px">${t('pendingApproval')}</p>`;
  const extra = () => {
    const role = $('[name=role]', $('#f-reg')).value;
    $('#reg-extra').innerHTML = role === 'merchant' ? `
      <label>${t('tradeName')}</label><input name="trade_name" required minlength="2">
      <label>${t('shopName')}</label><input name="shop_name" required>
      <label>${t('street')}</label><input name="street" required>
      <label>${t('commune')}</label><select name="commune">${['Oran','Bir El Djir','Es Senia','Sidi Chami','Ain Turk','Karma','Gdyel','Hassi Bounif'].map(c => `<option>${c}</option>`).join('')}</select>
      <label>${t('registerNumber')}</label><input name="register_number">
      <label>${t('openHours')}</label><input name="open_hours" placeholder="09:00–22:00">
      <label>${t('shopGps')}</label>
      <div class="row"><input name="lat" type="number" step="0.000001" placeholder="lat" required><input name="lng" type="number" step="0.000001" placeholder="lng" required>
      <button type="button" class="btn ghost small" id="gps-btn">GPS</button></div>` : `
      <label>${t('vehicle')}</label><select name="vehicle"><option value="motorbike">${t('motorbike')}</option><option value="car">${t('car')}</option><option value="bicycle">${t('bicycle')}</option></select>
      <label>${t('documents')}</label><p class="muted">${t('docsHint')}</p>
      ${DOC_KINDS.map(([k, lk]) => `<div data-doc-row="${k}"><label>${t(lk)} *</label><input type="file" data-doc="${k}" accept="image/*"></div>`).join('')}`;
    const gb = $('#gps-btn'); if (gb) gb.onclick = async () => { try { const p = await gpsNow(); $('[name=lat]').value = p.lat.toFixed(6); $('[name=lng]').value = p.lng.toFixed(6); } catch { showMsg('#auth-msg', t('gpsNeeded')); } };
    // Bicycle needs no licence: hide its row (and it is not required —
    // see the submit handler). Motorbike/car show all 9 rows.
    const vs = $('[name=vehicle]', $('#f-reg'));
    if (vs) vs.onchange = () => { const lr = $('[data-doc-row="licence"]', $('#f-reg')); if (lr) lr.style.display = vs.value === 'bicycle' ? 'none' : ''; };
  };
  extra();
  $('[name=role]', $('#f-reg')).onchange = extra;
  $('#f-reg').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = { role: f.get('role'), name: f.get('name'), email: f.get('email'), phone: f.get('phone'), password: f.get('password') };
    if (body.role === 'merchant') Object.assign(body, { trade_name: f.get('trade_name'), shop_name: f.get('shop_name'), street: f.get('street'), commune: f.get('commune'), register_number: f.get('register_number'), open_hours: f.get('open_hours'), lat: Number(f.get('lat')), lng: Number(f.get('lng')) });
    else {
      body.vehicle = f.get('vehicle');
      // One file per kind, by name — never by position. Missing kinds are
      // named to the user before anything is sent, instead of the server
      // answering 400 MISSING_DOCUMENT after the upload.
      const required = DOC_KINDS.filter(([k]) => k !== 'licence' || body.vehicle !== 'bicycle');
      body.documents = [];
      const missing = [];
      for (const [kind, labelKey] of required) {
        const input = $(`[data-doc="${kind}"]`, $('#f-reg'));
        const file = input && input.files && input.files[0];
        if (!file) { missing.push(t(labelKey)); continue; }
        body.documents.push({ kind, data: await fileToB64(file) });
      }
      if (missing.length) { showMsg('#auth-msg', `${t('docsMissing')}: ${missing.join(', ')}`); return; }
    }
    if (f.get('captchaId')) { body.captchaId = f.get('captchaId'); body.captchaAnswer = f.get('captchaAnswer'); }
    try { await api('/api/register', 'POST', body); showMsg('#auth-msg', 'OK — ' + t('pendingApproval'), true); }
    catch (err) {
      if (String(err.message).includes('CAPTCHA')) return loadCaptcha('#captcha-box', '#f-reg');
      showMsg('#auth-msg', err.message);
    }
  };
}

// ================= SHARED: notifications / support / account =================
async function notifView() {
  const d = await api('/api/notifications');
  // REDESIGN 22 Dec 2026 (notifications variant 4): the split shop/courier
  // alert columns are REPLACED by one vertical timeline, newest first,
  // plus a "ملخص اليوم" side card. The /api/notifications inbox has NO
  // shop/courier field (its rows carry only kind/title/body), so it stays
  // below the timeline as the unchanged inbox. Every timeline item comes
  // from a real endpoint — tickets (enriched for the requester name),
  // pending orders, pending couriers, and the latest courier assignment
  // (from /api/admin/map, timed by stage_at.assigned). Nothing invented.
  let tk = { items: [] };
  try { tk = await api('/api/support/tickets'); } catch { tk = { items: [] }; }
  let enriched = { items: [] };
  try { enriched = await api('/api/admin/support'); } catch { enriched = { items: [] }; }
  const byId = {};
  for (const x of (enriched.items || [])) byId[x.id] = x;
  const tickets = (tk.items || []).slice().sort((a, b) => ((a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1)) || (b.created_at - a.created_at));
  // 25 Dec 2026 (auto-dispatch): new orders are born 'searching' (no
  // admin review gate), so the timeline's waiting-orders list reads the
  // broadcast pool, not legacy 'pending_admin'.
  let waitingOrders = [];
  try { const o = await api('/api/admin/orders?status=searching'); waitingOrders = o.items || []; } catch { waitingOrders = []; }
  let pendingCouriers = [];
  try { const c = await api('/api/admin/accounts?role=courier'); pendingCouriers = (c.items || []).filter(u => u.courier_status === 'pending'); } catch { pendingCouriers = []; }
  let assigned = [];
  try { const m = await api('/api/admin/map'); MAP_DATA = m; assigned = (m.couriers || []).filter(c => c.current_order); } catch { assigned = []; }
  const openTickets = tickets.filter(x => x.status === 'open').length;
  const tl = [];
  for (const x of tickets) {
    const e = byId[x.id] || x;
    tl.push({ at: x.created_at, dot: x.status === 'open' ? '' : 'grey',
      title: `${t('supportTicket')}${ticketLabel1006(e)} — ${esc(x.subject)}`,
      sub: `${e.requester_name ? esc(e.requester_name) + ' · ' : ''}${x.role === 'merchant' ? t('fromMerchant') : t('fromCourier')} · ${x.status === 'open' ? t('st_open') : t('st_closed')}`,
      action: act('ticketOpen', x.id) });
  }
  for (const o of waitingOrders) tl.push({ at: o.created_at, dot: 'amber',
    title: `${t('orderPendingReview')} ${esc(o.number)}`,
    sub: `${esc(o.trade_name)} — ${fmt(o.total_amount)}`,
    action: act('adminOrderDetail', o.id) });
  for (const u of pendingCouriers) tl.push({ at: u.created_at, dot: 'amber',
    title: `${t('newCourierPending')} · ${esc(u.name)}`,
    sub: `${esc(u.phone || '')} · ${t('couriers')}`,
    action: act('go', 'couriers') });
  for (const c of assigned) {
    const o = c.current_order;
    tl.push({ at: (o.stage_at && o.stage_at.assigned) || o.created_at || Date.now(), dot: 'green',
      title: `${t('assignedToOrder')} ${esc(o.number)}`,
      sub: `${esc(c.name)} · ${pill(o.status)}`,
      action: act('adminOrderDetail', o.id) });
  }
  tl.sort((a, b) => b.at - a.at);
  // ADMIN-PORT (k): bulk mark-all-read + the per-item button now says what
  // it does (it was mislabelled t('close') — it marks read, it closes nothing).
  app.innerHTML = `<h1>${t('notifications')} (${d.unread})</h1>
  ${d.unread ? `<div class="row" style="margin-bottom:12px"><button class="btn" ${act('markAllRead')}>${t('markAllRead')}</button></div>` : ''}
  <div class="dash-cols">
    <div class="dash-main"><div class="panel" style="margin-top:0">
      <div class="panel-title">${t('notifications')}</div>
      <div class="panel-sub">${t('newestFirst')}</div>
      <div class="notif-timeline">
        ${tl.map(x => `<div class="ntl-item"><span class="ntl-dot ${x.dot}"></span><div class="grow"><button type="button" class="link-btn" ${x.action} style="text-align:start"><b>${x.title}</b></button><p class="muted">${x.sub}</p></div><time class="ntl-time" dir="ltr">${dtLtr(x.at)}</time></div>`).join('') || `<p class="muted">${t('noData')}</p>`}
      </div>
    </div>
    <h2>${t('inboxTitle')}</h2>` + (d.items.length ? d.items.map(n => `
    <div class="card"><b>${esc(n.title)}</b><p>${esc(n.body)}</p><p class="muted">${dt(n.created_at)}</p>
    <button class="btn ghost small" ${act('markRead', n.id)}>${t('markRead')}</button></div>`).join('') : `<p class="muted">${t('noData')}</p>`) + `</div>
    <div class="dash-side"><div class="panel" style="margin-top:0">
      <div class="panel-title">${t('todaySummary')}</div>
      <p><span class="pill red num">${d.unread} ${t('newOnes')}</span></p>
      <p class="muted">${waitingOrders.length} ${t('waitingOrders')}</p>
      ${waitingOrders.length ? `<p>${waitingOrders.map(o => `<b class="num" dir="ltr">${esc(o.number)}</b>`).join(' · ')}</p>` : ''}
      ${pendingCouriers.length ? `<p>${t('courierPendingReview')}: <b>${esc(pendingCouriers[0].name)}</b></p>` : ''}
      ${tickets.length ? `<p>${t('supportTicket')}${ticketLabel1006(byId[tickets[0].id] || tickets[0])} · ${pill(tickets[0].status)}</p>` : ''}
    </div></div>
  </div>`;
}
window.markRead = async (id) => { await api(`/api/notifications/${id}/read`, 'POST'); notifView(); };
window.markAllRead = async () => { await api('/api/notifications/read-all', 'POST'); notifView(); };

async function supportView() {
  // NOTES 21 DEC 2026 (#20): the support section is SPECIAL — an
  // eye-catching banner with a pulsing badge and the open-ticket count,
  // and open tickets get the urgent highlight, so replies are fast.
  // NOTES 24–29 (22 Dec 2026, #24): the admin reads the enriched
  // /api/admin/support threads — each card shows WHO asked (name, phone,
  // courier/shop label), the request type (kind), their CURRENT order
  // (number + stage, when there is one) and WHAT THEY NEED (first-message
  // excerpt). The WhatsApp-style chat bubbles (PR #18) and the red urgent
  // banner are kept. Other roles keep their own tickets list.
  // REDESIGN 22 Dec 2026 (support variant 2): three columns — contacts
  // (right) / tickets (middle) / chat (left). Clicking a ticket opens
  // its real chat inline in the left column (ticketOpen renders there
  // when this view is showing); the full-page chat stays for the
  // dashboard / notifications entry points.
  const isAdmin = ME.user.role === 'admin';
  let d;
  if (isAdmin) {
    try { d = await api('/api/admin/support'); d = { items: d.items }; } catch { d = { items: [] }; }
  } else {
    d = await api('/api/support/tickets');
  }
  const open = (d.items || []).filter(x => x.status === 'open');
  const roleLabel = (x) => x.role === 'merchant' || x.role === 'shop' ? t('fromMerchant') : x.role === 'courier' ? t('fromCourier') : esc(x.role || '');
  // Same kind titles as the alerts view — 'order' is a problem with an
  // order, 'customer' a problem with a customer; any other kind keeps its
  // real code, never a renamed or invented title.
  const kindLabel = (x) => x.kind === 'customer' ? t('problemCustomer') : x.kind === 'order' ? t('problemOrder') : esc(x.kind || '');
  const card = (x) => isAdmin
    ? `<div class="card support-thread${x.status === 'open' ? ' support-urgent' : ''}" ${act('ticketOpen', x.id)}>
      <div class="support-thread-head"><b>${esc(x.requester_name || x.user_name || '')}</b> ${pill(x.status)}<span class="muted">${roleLabel(x)}${x.requester_phone ? ` · <a href="tel:${esc(x.requester_phone)}"><span dir="ltr">${esc(x.requester_phone)}</span></a>` : ''}</span></div>
      <p class="muted support-thread-meta">${t('requestType')}: <b>${kindLabel(x)}</b>${x.current_order_number ? ` · ${t('currentOrder')}: <b class="num" dir="ltr">${esc(x.current_order_number)}</b> ${pill(x.current_order_status)}` : ''}</p>
      ${x.first_message ? `<p class="support-first">${esc(x.first_message)}</p>` : (x.last_message ? `<p class="muted">${t('lastMessage')}: ${esc(x.last_message)}</p>` : '')}
      <div class="row" style="margin-top:8px"><button class="btn ghost small" ${act('ticketOpen', x.id)}>${t('open')}</button></div></div>`
    : `<div class="card" ${act('ticketOpen', x.id)}><b>${esc(x.subject)}</b> ${pill(x.status)} <span class="muted">${dt(x.created_at)}</span>
      <div class="row" style="margin-top:8px"><button class="btn ghost small" ${act('ticketOpen', x.id)}>${t('open')}</button></div></div>`;
  if (!isAdmin) {
    app.innerHTML = `<h1>${t('support')}</h1>
  <div class="card"><form id="f-ticket"><label>${t('subject')}</label><input name="subject" required>
  <label>${t('message')}</label><textarea name="message" rows="3" required></textarea>
  <button class="btn" style="margin-top:10px">${t('send')}</button></form></div>
  ${d.items.map(card).join('') || `<p class="muted">${t('noData')}</p>`}`;
    $('#f-ticket').onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); await api('/api/support/tickets', 'POST', { subject: f.get('subject'), message: f.get('message'), kind: 'other' }); supportView(); };
    return;
  }
  if (!d.items.find(x => x.id === SUPPORT_SELECTED_TICKET)) SUPPORT_SELECTED_TICKET = d.items[0] ? d.items[0].id : null;
  app.innerHTML = `<h1>${t('support')}</h1>
  <div class="support-banner"><span class="pulse-dot" aria-hidden="true"></span><div><b>🚨 ${t('supportUrgent')}</b><p>${t('supportUrgentSub')}</p></div><span class="support-count num">${open.length} ${t('supportOpenCount')}</span></div>
  <div class="supp-cols">
    <div class="card supp-col supp-contacts"><h3 style="margin-top:0">${t('contacts')}</h3>
      ${isAdmin ? '<div id="admin-support-new"></div>' : ''}
    </div>
    <div class="card supp-col supp-tickets"><h3 style="margin-top:0">${t('tickets')}</h3>
      <div class="supp-scroll">${d.items.map(card).join('') || `<p class="muted">${t('noTickets')}</p>`}
      ${open.length === 0 && d.items.length ? `<p class="muted">${t('noOpenTicketsCol')}</p>` : ''}</div>
    </div>
    <div class="card supp-col supp-chat" id="supp-chat"><p class="muted">${t('loading')}</p></div>
  </div>`;
  renderSupportComposer();
  if (SUPPORT_SELECTED_TICKET) renderSupportChat(SUPPORT_SELECTED_TICKET, d.items.find(x => x.id === SUPPORT_SELECTED_TICKET));
  else { const host = $('#supp-chat'); if (host) host.innerHTML = `<h3 style="margin-top:0">${t('chat')}</h3><p class="muted">${t('selectTicket')}</p>`; }
}
// NOTES 24–29 (22 Dec 2026, #26): admin-initiated support conversation.
// The "الموضوع + الرسالة" new-ticket form is GONE from the admin Support
// page — in its place the admin picks a courier or a shop from the real
// contacts list (GET /api/admin/support/contacts, searchable by name or
// phone, showing status + current order), writes a message and sends it;
// it opens as a REAL chat thread, not subject + message. The courier/shop
// form above is untouched — it is their only way to contact support.
let SUPPORT_SELECTED = null;
async function renderSupportComposer() {
  const box = $('#admin-support-new');
  if (!box) return;
  SUPPORT_SELECTED = null;
  box.innerHTML = `<div class="card support-composer"><h3>${t('messageTo')}</h3>
  <input id="support-contact-search" placeholder="${t('searchContacts')}" autocomplete="off">
  <div id="support-contacts" class="contacts-list"><p class="muted">${t('chooseContact')}</p></div>
  <label>${t('message')}</label><textarea id="support-new-message" rows="3"></textarea>
  <button class="btn" style="margin-top:10px" ${act('supportSendNew')}>${t('send')}</button><div id="support-new-msg"></div></div>`;
  const listEl = $('#support-contacts');
  const load = async (search = '') => {
    let cd = { items: [] };
    try { cd = await api('/api/admin/support/contacts' + (search ? '?search=' + encodeURIComponent(search) : '')); } catch { cd = { items: [] }; }
    const items = cd.items || [];
    listEl.innerHTML = items.length ? items.map(c => {
      const roleLabel = c.role === 'shop' ? t('merchant') : t('courier');
      return `<button type="button" class="contact-row${SUPPORT_SELECTED === c.user_id ? ' on' : ''}" data-contact="${esc(c.user_id)}"><b>${esc(c.name)}</b><span class="muted">${roleLabel} · <span dir="ltr">${esc(c.phone)}</span></span>${pill(c.status)}${c.current_order_number ? `<span class="muted">${t('currentOrder')}: <b class="num" dir="ltr">${esc(c.current_order_number)}</b> ${pill(c.current_order_status)}</span>` : ''}</button>`;
    }).join('') : `<p class="muted">${t('noData')}</p>`;
    listEl.querySelectorAll('[data-contact]').forEach(b => { b.onclick = () => {
      SUPPORT_SELECTED = b.dataset.contact;
      listEl.querySelectorAll('.contact-row').forEach(r => r.classList.toggle('on', r.dataset.contact === SUPPORT_SELECTED));
    }; });
    // REDESIGN 22 Dec 2026: a "مراسلة" / "طلب وثيقة" button elsewhere
    // (shops, couriers, documents) preselects that contact here and
    // prefills the draft message — the admin only has to press send.
    if (SUPPORT_PRESELECT) {
      const pre = SUPPORT_PRESELECT;
      SUPPORT_PRESELECT = null;
      const found = items.find(c => String(c.user_id) === String(pre.userId));
      if (found) {
        SUPPORT_SELECTED = found.user_id;
        listEl.querySelectorAll('.contact-row').forEach(r => r.classList.toggle('on', r.dataset.contact === SUPPORT_SELECTED));
        const ta = $('#support-new-message');
        if (ta && pre.draft) ta.value = pre.draft;
      }
    }
  };
  await load();
  let timer = null;
  $('#support-contact-search').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => load(e.target.value.trim()), 300);
  });
}
window.supportSendNew = async () => {
  if (!SUPPORT_SELECTED) return showMsg('#support-new-msg', t('noContactSelected'));
  const msg = ($('#support-new-message')?.value || '').trim();
  if (!msg) return showMsg('#support-new-msg', t('emptyMessage'));
  try {
    const r = await api('/api/support/tickets', 'POST', { user_id: SUPPORT_SELECTED, message: msg });
    ticketOpen(r.id);
  } catch (e) { showMsg('#support-new-msg', e.message); }
};
// GAPS FIX 21 DEC 2026 (#7): WhatsApp-style chat bubbles — the viewer's
// own messages on one side, the other party's on the other, with a small
// sender label + time. sender_role is 'admin' | 'courier' | 'merchant' |
// 'assistant' (AI reply); 'me' is the viewer's own role.
const chatWho = (r) => r === 'admin' ? t('admin') : r === 'courier' ? t('fromCourier') : (r === 'merchant' || r === 'shop') ? t('fromMerchant') : r === 'assistant' ? t('assistant') : esc(r);
const chatIsMe = (r) => ME.user.role === 'admin' ? r === 'admin' : ME.user.role === 'merchant' ? (r === 'merchant' || r === 'shop') : r === 'courier';
window.ticketOpen = async (id) => {
  // REDESIGN 22 Dec 2026 (support variant 2): inside the 3-column
  // Support view the chat opens inline in the left column; everywhere
  // else (dashboard, notifications) it stays the full-page chat.
  if (VIEW === 'support' && $('#supp-chat')) { renderSupportChat(id); return; }
  const d = await api(`/api/support/tickets/${id}/messages`);
  const canClose = d.ticket.status === 'open' && (ME.user.role === 'admin' || d.ticket.user_id === ME.user.id);
  app.innerHTML = `<h1>${esc(d.ticket.subject)}</h1>${pill(d.ticket.status)}
  <div class="card chat-thread">${d.messages.map(m => chatIsMe(m.sender_role)
    ? `<div class="chat-msg me"><div class="chat-body">${esc(m.body)}</div><time class="muted" dir="ltr">${dtLtr(m.at)}</time></div>`
    : `<div class="chat-msg them"><span class="chat-who">${chatWho(m.sender_role)}</span><div class="chat-body">${esc(m.body)}</div><time class="muted" dir="ltr">${dtLtr(m.at)}</time></div>`).join('') || `<p class="muted">${t('noData')}</p>`}</div>
  <form id="f-reply"><label>${t('message')}</label><textarea name="body" rows="3" required></textarea>
  <button class="btn" style="margin-top:10px">${t('send')}</button></form>
  ${canClose ? `<button class="btn ghost" ${act('closeTicket', id)}>${t('closeTicket')}</button> ` : ''}
  <button class="btn ghost" ${act('supportView')}>${t('back')}</button>`;
  $('#f-reply').onsubmit = async (e) => { e.preventDefault(); await api(`/api/support/tickets/${id}/messages`, 'POST', { body: new FormData(e.target).get('body') }); ticketOpen(id); };
};
// ADMIN-PORT (h): close-ticket button — admin or ticket owner (the API
// enforces the same rule; previously the button did not exist at all).
window.closeTicket = async (id) => { await api(`/api/support/tickets/${id}/close`, 'POST'); supportView(); };

// REDESIGN 22 Dec 2026 (support variant 2): the selected ticket's real
// chat, rendered inline in the left column — same WhatsApp-style bubbles
// as the full-page chat (ticketOpen), same reply endpoint, same close
// button. A reply re-opens a closed thread (server behaviour).
async function renderSupportChat(id, ticket) {
  const host = $('#supp-chat');
  if (!host) return;
  SUPPORT_SELECTED_TICKET = id;
  let d;
  try { d = await api(`/api/support/tickets/${id}/messages`); } catch (e) { host.innerHTML = `<div class="error">${esc(e.message)}</div>`; return; }
  const canClose = d.ticket.status === 'open' && (ME.user.role === 'admin' || d.ticket.user_id === ME.user.id);
  const name = (ticket && (ticket.requester_name || ticket.user_name)) || d.ticket.subject;
  host.innerHTML = `<div class="row"><h3 style="margin:0">${esc(name)}</h3><span style="margin-inline-start:auto">${pill(d.ticket.status)}</span></div>
  <p class="muted">${d.ticket.status === 'open' ? t('openChat') : t('closedChat')} · ${esc(d.ticket.subject)}${ticketLabel1006(ticket || d.ticket)}</p>
  <div class="chat-thread supp-scroll" style="flex:1">${d.messages.map(m => chatIsMe(m.sender_role)
    ? `<div class="chat-msg me"><div class="chat-body">${esc(m.body)}</div><time class="muted" dir="ltr">${dtLtr(m.at)}</time></div>`
    : `<div class="chat-msg them"><span class="chat-who">${chatWho(m.sender_role)}</span><div class="chat-body">${esc(m.body)}</div><time class="muted" dir="ltr">${dtLtr(m.at)}</time></div>`).join('') || `<p class="muted">${t('noData')}</p>`}</div>
  <form id="f-reply-inline"><label>${t('message')}</label><textarea name="body" rows="3" required placeholder="${t('writeMessage')}"></textarea>
  <button class="btn" style="margin-top:10px">${t('send')}</button></form>
  ${canClose ? `<button class="btn ghost" ${act('closeTicket', id)} style="margin-top:8px">${t('closeTicket')}</button> ` : ''}`;
  const f = $('#f-reply-inline');
  if (f) f.onsubmit = async (e) => { e.preventDefault(); await api(`/api/support/tickets/${id}/messages`, 'POST', { body: new FormData(e.target).get('body') }); renderSupportChat(id); };
}
function accountView() {
  const u = ME.user;
  app.innerHTML = `<h1>${t('account')}</h1>
  <div class="card"><dl class="kv"><dt>${t('name')}</dt><dd>${esc(u.name)}</dd><dt>${t('email')}</dt><dd>${esc(u.email)}</dd><dt>${t('phone')}</dt><dd>${esc(u.phone)}</dd><dt>${t('status')}</dt><dd>${pill(u.status)}</dd></dl></div>
  <div class="card"><h3>${t('changePassword')}</h3><form id="f-pw">
    <label>${t('currentPassword')}</label><input name="current" type="password" required>
    <label>${t('newPassword')}</label><input name="next" type="password" required minlength="8">
    <button class="btn" style="margin-top:10px">${t('save')}</button></form><div id="pw-msg"></div></div>
  ${u.role === 'admin' ? `<div class="card"><h3>${t('twofaToggle')}</h3><p>${t('twofaToggle')}: <b>${u.twofa_enabled ? t('enabled') : t('disabled')}</b></p>
    <form id="f-2fa"><label>${t('password')}</label><input name="password" type="password" required>
    <button class="btn" name="on" value="1">${t('enabled')}</button> <button class="btn ghost" name="off" value="1">${t('disabled')}</button></form><div id="fa-msg"></div></div>` : ''}`;
  $('#f-pw').onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); try { await api('/api/change-password', 'POST', { current: f.get('current'), next: f.get('next') }); showMsg('#pw-msg', 'OK', true); } catch (err) { showMsg('#pw-msg', err.message); } };
  const f2 = $('#f-2fa');
  if (f2) f2.onsubmit = async (e) => { e.preventDefault(); const en = e.submitter?.name === 'on'; try { await api('/api/toggle-2fa', 'POST', { password: new FormData(e.target).get('password'), enabled: en }); showMsg('#fa-msg', 'OK', true); await loadMe(); } catch (err) { showMsg('#fa-msg', err.message); } };
}

// ================= MERCHANT =================
function merchantNav() {
  // ADMIN REDESIGN: the nav lives in the top bar (row 2, #topnav) now,
  // not inside the page content. It still returns '' so the ${merchantNav()}
  // call sites in the views keep working unchanged.
  const html = [['home', t('home')], ['orders', t('orders')], ['new', t('newOrder')], ['wallet', t('wallet')], ['customers', t('customers')], ['notif', t('notifications')], ['support', t('support')], ['account', t('account')]].map(([v, l]) => `<button class="tb-item ${VIEW === v ? 'on' : ''}" ${act('go', v)}>${l}</button>`).join('');
  const nav = $('#topnav');
  if (nav) nav.innerHTML = html;
  return '';
}
async function merchantHome() {
  const d = await api('/api/shop/stats');
  const orders = await api('/api/orders?page=1');
  app.innerHTML = `${merchantNav()}
  <h1>${esc(d.shop.trade_name)}</h1><p class="muted">${esc(d.shop.street)}, ${esc(d.shop.commune)}, Oran ${pill(d.shop.status)}</p>
  <div class="grid c4">
    <div class="card stat"><b>${d.orders}</b><span>${t('orders')}</span></div>
    <div class="card stat"><b>${d.activeOrders}</b><span>${t('pendingOrders')}</span></div>
    <div class="card stat"><b>${d.deliveredToday}</b><span>${t('deliveredToday')}</span></div>
    <div class="card stat"><b>${fmt(d.revenue)}</b><span>${t('total')}</span></div>
  </div>
  <h2>${t('orders')}</h2>
  ${orders.items.slice(0, 5).map(orderCard).join('') || `<p class="muted">${t('noData')}</p>`}`;
}
function orderCard(o) {
  return `<div class="card"><div class="row"><b>${esc(o.number)}</b> ${pill(o.status)} <span class="grow"></span><b>${fmt(o.total_amount)}</b></div>
  <p class="muted">${esc(o.customer_name || '')} · ${esc(o.customer_commune || '')} · ${dt(o.created_at)}</p>
  <p>${t('food')}: ${fmt(o.food_amount)} · ${t('delivery')}: ${fmt(o.delivery_amount)} · ${o.distance_km} ${t('km')}</p>
  <button class="btn ghost small" ${act('orderDetail', o.id)}>${t('open')}</button></div>`;
}
async function merchantOrders() {
  const d = await api('/api/orders?page=1');
  app.innerHTML = `${merchantNav()}<h1>${t('orders')}</h1>${d.items.map(orderCard).join('') || `<p class="muted">${t('noData')}</p>`}`;
}
window.orderDetail = async (id) => {
  const d = await api(`/api/orders/${id}`);
  const o = d.order;
  app.innerHTML = `${merchantNav()}<h1>${esc(o.number)} ${pill(o.status)}</h1>
  <div class="card"><dl class="kv">
    <dt>${t('customer')}</dt><dd>${esc(o.customer_name)} ${esc(o.customer_surname)} — ${esc(o.customer_phone)}</dd>
    <dt>${t('address')}</dt><dd>${esc(o.customer_address)}, ${esc(o.customer_commune)}</dd>
    <dt>${t('food')}</dt><dd>${fmt(o.food_amount)}</dd>
    <dt>${t('delivery')}</dt><dd>${fmt(o.delivery_amount)} (${o.distance_km} ${t('km')})</dd>
    <dt>${t('total')}</dt><dd>${fmt(o.total_amount)}</dd>
    ${o.delivery_code ? `<dt>${t('deliveryCode')}</dt><dd><b>${esc(o.delivery_code)}</b></dd>` : ''}
    <dt>${t('shopAddress')}</dt><dd>${esc(o.shop_address)}</dd>
  </dl>
  <h3>Timeline</h3><ul class="timeline">${o.events.map(e => `<li class="done"><b>${esc(e.status)}</b> <span class="muted">${dt(e.at)}</span>${e.note ? `<br>${esc(e.note)}` : ''}</li>`).join('')}</ul>
  ${['pending_admin', 'searching'].includes(o.status) ? `<button class="btn ghost" ${act('cancelOrder', o.id)}>${t('cancel')}</button>` : ''}
  </div>`;
};
window.cancelOrder = async (id) => { await api(`/api/orders/${id}/cancel`, 'POST'); merchantOrders(); };
function merchantNew() {
  app.innerHTML = `${merchantNav()}<h1>${t('createOrder')}</h1>
  <div class="card"><form id="f-order">
    <label>${t('customerName')}</label><input name="customer_name" required>
    <label>${t('customerSurname')}</label><input name="customer_surname">
    <label>${t('customerPhone')}</label><input name="customer_phone" required>
    <label>${t('customerAddress')}</label><input name="customer_address" required>
    <label>${t('commune')}</label><select name="customer_commune">${['Oran', 'Bir El Djir', 'Hassi Ben Okba', 'Hassi Bounif', 'Es Senia', 'Karma', 'Sidi Chami', 'Ain Turk', 'El Ancor', 'Mers El Kebir', 'Bousfer', 'Gdyel', 'Ben Freha', 'Hassi Mefsoukh', 'Arzew', 'Sidi Ben Yebka', 'Ain Bia', 'Bethioua', 'Marsa El Hadjadj', 'Ain El Kerma', 'Boutlelis', 'Misserghin', 'Boufatis', 'El Braya', 'Oued Tlelat', 'Tafraoui'].map(c => `<option>${c}</option>`).join('')}</select>
    <label>${t('chooseOnMap')}</label><div id="cust-map" class="map small"></div>
    <div class="row"><input name="customer_lat" type="number" step="0.000001" placeholder="lat" required><input name="customer_lng" type="number" step="0.000001" placeholder="lng" required></div>
    <label>${t('foodPrice')}</label><input name="food_amount" type="number" min="1" required>
    <label>${t('items')}</label><input name="items" placeholder="sandwich, pizza…">
    <label>${t('prep')}</label><select name="prep_minutes"><option value="0">${t('prepNow')}</option><option value="20">20 min</option><option value="30">30 min</option><option value="40">40 min</option></select>
    <label>${t('notes')}</label><textarea name="notes" rows="2"></textarea>
    <p class="muted">${t('priceEstimate')}: 55 DA/km, min 250 DA — ${t('delivery')}.</p>
    <button class="btn block" style="margin-top:10px">${t('submitOrder')}</button>
  </form><div id="order-msg"></div></div>`;
  const m = initMap('cust-map');
  let marker = null;
  if (m) m.on('click', (e) => { $('[name=customer_lat]').value = e.latlng.lat.toFixed(6); $('[name=customer_lng]').value = e.latlng.lng.toFixed(6); if (marker) marker.setLatLng(e.latlng); else marker = L.marker(e.latlng).addTo(m); });
  $('#f-order').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    // FINAL EXECUTION (20 Dec 2026): idempotency key. The server restores
    // the original order when it sees the same key twice (Phase 13 F3),
    // but the app never sent one — a double tap created two orders. One
    // fresh key per submit attempt, and the button is disabled while the
    // request is in flight so a double tap cannot even send twice.
    const btn = $('#f-order button[type=submit], #f-order .btn.block');
    if (btn) btn.disabled = true;
    const body = { idempotency_key: (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'k_' + Date.now() + '_' + Math.random().toString(36).slice(2)), customer_name: f.get('customer_name'), customer_surname: f.get('customer_surname'), customer_phone: f.get('customer_phone'), customer_address: f.get('customer_address'), customer_commune: f.get('customer_commune'), customer_lat: Number(f.get('customer_lat')), customer_lng: Number(f.get('customer_lng')), food_amount: Number(f.get('food_amount')), items: String(f.get('items') || '').split(',').map(s => s.trim()).filter(Boolean), notes: f.get('notes'), prep_minutes: Number(f.get('prep_minutes')) };
    try { const d = await api('/api/orders', 'POST', body); showMsg('#order-msg', `${t('waitingReview')} — ${d.number} · ${fmt(d.total_amount)} · ${t('deliveryCode')}: ${d.delivery_code}`, true); }
    catch (err) { showMsg('#order-msg', err.message); }
    finally { if (btn) btn.disabled = false; }
  };
}
async function merchantWallet() {
  const d = await api('/api/shop/wallet');
  app.innerHTML = `${merchantNav()}<h1>${t('wallet')}</h1>
  <div class="grid c2"><div class="card stat"><b>${fmt(d.foodOwedToShop)}</b><span>${t('food')} (à recevoir)</span></div>
  <div class="card stat"><b>${fmt(d.blancooFees)}</b><span>${t('blancooFees')}</span></div></div>
  <div class="card"><table><tr><th>${t('orderNum')}</th><th>${t('food')}</th><th>${t('delivery')}</th><th>${t('total')}</th></tr>
  ${d.items.map(i => `<tr><td>${esc(i.number)}</td><td>${fmt(i.food_amount)}</td><td>${fmt(i.delivery_amount)}</td><td>${fmt(i.total)}</td></tr>`).join('')}</table></div>`;
}
async function merchantCustomers() {
  const d = await api('/api/customers');
  app.innerHTML = `${merchantNav()}<h1>${t('customers')}</h1>
  ${d.items.map(c => `<div class="card"><b>${esc(c.customer_name)} ${esc(c.customer_surname)}</b><p class="muted">${esc(c.customer_phone)} — ${esc(c.customer_address)}, ${esc(c.customer_commune)}</p></div>`).join('') || `<p class="muted">${t('noData')}</p>`}`;
}

// ================= COURIER =================
function courierNav() {
  // ADMIN REDESIGN: see merchantNav — nav lives in the top bar (#topnav).
  const html = [['home', t('home')], ['available', t('availableOrders')], ['myorders', t('myOrders')], ['rewards', t('rewards')], ['notif', t('notifications')], ['support', t('support')], ['account', t('account')]].map(([v, l]) => `<button class="tb-item ${VIEW === v ? 'on' : ''}" ${act('go', v)}>${l}</button>`).join('');
  const nav = $('#topnav');
  if (nav) nav.innerHTML = html;
  return '';
}
async function courierHome() {
  const d = await api('/api/courier/stats');
  const c = d.courier;
  app.innerHTML = `${courierNav()}<h1>${esc(c.name)}</h1><p class="muted">${esc(c.vehicle)} · ${pill(c.status)} · ${t('acceptance')}: ${d.acceptance_rate}%</p>
  <div class="grid c3">
    <div class="card stat"><b>${d.delivered}</b><span>${t('deliveredCount')}</span></div>
    <div class="card stat"><b>${fmt(d.earnings)}</b><span>${t('earnings')}</span></div>
    <div class="card stat"><b>${d.firstWeekOrders}/10</b><span>${t('firstWeek')}</span></div>
  </div>
  <div class="card"><h3>${c.online ? t('goOffline') : t('goOnline')}</h3>
    <p class="muted">${t('gpsNeeded')}</p>
    <div class="row"><button class="btn" id="gps-share">GPS</button>
    <button class="btn ${c.online ? 'grey' : 'green'}" id="online-btn">${c.online ? t('goOffline') : t('goOnline')}</button></div>
    <div id="courier-msg"></div></div>
  <div id="courier-map" class="map"></div>`;
  const m = initMap('courier-map');
  if (m && c.last_lat) { L.marker([c.last_lat, c.last_lng]).addTo(m).bindPopup(esc(c.name)); m.setView([c.last_lat, c.last_lng], 14); }
  $('#gps-share').onclick = async () => {
    try { const p = await gpsNow(); await api('/api/courier/gps', 'POST', p); showMsg('#courier-msg', 'OK — GPS ' + p.lat.toFixed(4) + ', ' + p.lng.toFixed(4), true); }
    catch (e) { showMsg('#courier-msg', e.message); }
  };
  $('#online-btn').onclick = async () => {
    try { await api('/api/courier/online', 'POST', { online: !c.online }); courierHome(); }
    catch (e) { showMsg('#courier-msg', e.message); }
  };
}
async function courierAvailable() {
  const d = await api('/api/courier/available-orders');
  app.innerHTML = `${courierNav()}<h1>${t('availableOrders')}</h1>
  ${d.items.map(o => `<div class="card"><div class="row"><b>${esc(o.number)}</b> ${pill(o.status)}<span class="grow"></span><b>${fmt(o.total_amount)}</b></div>
    <p>${esc(o.shop_name)} — ${esc(o.shop_address)}</p>
    <p class="muted">${o.distance_km} ${t('km')} · ${t('food')}: ${fmt(o.food_amount)} · ${t('delivery')}: ${fmt(o.delivery_amount)}</p>
    <div class="row"><button class="btn" ${act('courierAccept', o.id)}>${t('accept')}</button>
    <button class="btn ghost" ${act('courierDecline', o.id)}>${t('decline')}</button></div></div>`).join('') || `<p class="muted">${t('noData')}</p>`}`;
}
window.courierAccept = async (id) => { try { await api(`/api/courier/orders/${id}/accept`, 'POST'); go('myorders'); } catch (e) { alert(e.message); } };
window.courierDecline = async (id) => { await api(`/api/courier/orders/${id}/decline`, 'POST'); courierAvailable(); };
async function courierMyOrders() {
  const d = await api('/api/courier/orders');
  app.innerHTML = `${courierNav()}<h1>${t('myOrders')}</h1>
  ${d.items.map(o => `<div class="card"><div class="row"><b>${esc(o.number)}</b> ${pill(o.status)}<span class="grow"></span><b>${fmt(o.total_amount)}</b></div>
    <p>${esc(o.shop_name)} → ${esc(o.customer_name || '')}, ${esc(o.customer_commune || '')}</p>
    <p class="muted">${esc(o.customer_address || '')} · ${esc(o.customer_phone || '')}</p>
    ${o.status === 'assigned' ? `<button class="btn" ${act('courierStage', o.id, 'arrived_shop')}>${t('arrivedShop')}</button>` : ''}
    ${o.status === 'arrived_shop' ? `<button class="btn" ${act('courierStage', o.id, 'picked_up')}>${t('pickedUp')}</button>` : ''}
    ${o.status === 'picked_up' ? `<button class="btn" ${act('courierStage', o.id, 'arrived_customer')}>${t('arrivedCustomer')}</button>` : ''}
    ${o.status === 'arrived_customer' ? `<div class="row"><input id="code-${o.id}" placeholder="${t('enterCode')}" inputmode="numeric" maxlength="6" style="max-width:180px"><button class="btn green" ${act('courierDeliver', o.id)}>${t('deliver')}</button></div>` : ''}
    ${['assigned', 'arrived_shop'].includes(o.status) ? `<button class="btn ghost small" ${act('courierCancel', o.id)}>${t('cancel')}</button>` : ''}
  </div>`).join('') || `<p class="muted">${t('noData')}</p>`}`;
}
window.courierStage = async (id, stage) => { try { await api(`/api/courier/orders/${id}/stage`, 'POST', { stage }); courierMyOrders(); } catch (e) { alert(e.message); } };
window.courierDeliver = async (id) => { try { await api(`/api/courier/orders/${id}/deliver`, 'POST', { code: $('#code-' + id).value }); courierMyOrders(); } catch (e) { alert(e.message); } };
window.courierCancel = async (id) => { try { await api(`/api/courier/orders/${id}/cancel`, 'POST'); courierMyOrders(); } catch (e) { alert(e.message); } };
async function courierRewards() {
  const d = await api('/api/courier/stats');
  app.innerHTML = `${courierNav()}<h1>${t('rewards')}</h1>
  <div class="card"><b>${t('firstWeek')}</b><p>${d.firstWeekOrders}/10 — ${d.firstWeekReward ? fmt(d.firstWeekReward) + ' ✓' : ''}</p></div>
  <div class="card"><b>${t('referral')}</b><p>${t('referralCode')}: <b>${esc(d.referralCode)}</b></p><p>${t('earnings')}: ${fmt(d.referralCredits)}</p></div>`;
}

// ================= ADMIN =================
function adminNav() {
  // ADMIN RESTYLE (21 Dec 2026): Starloom sidebar nav (mockup v1) — the
  // admin's sections live in the right-hand sidebar (#sidebar-nav), not in
  // the top-bar pill row any more. Every real section stays reachable: the
  // 9 main items + the 6 former المزيد items are all plain sidebar items
  // now (no overflow menu). Counts come from NAV_COUNTS (real
  // /api/admin/stats + /api/admin/alerts only); a count with no data yet
  // stays hidden, never invented. Alert counts are red badges.
  // The two maps stay two separate sections, like the model — 'map' is the
  // couriers map, 'shopsMap' the shops map. 'shops'/'couriers' are the two
  // role tabs of the accounts list, shown as their own items like the
  // mockup (المتاجر / المندوبون).
  // NOTES 24–29 (22 Dec 2026, #25): the الحسابات section is GONE — the
  // nav item and the combined accounts view are deleted. The courier and
  // shop accounts themselves STAY, reachable via المندوبون / المحلات
  // (adminAccounts, same /api/admin/accounts?role=… approval flow).
  const pillBtn = (v, l, ck, alert) => {
    const n = ck ? (NAV_COUNTS[ck] || 0) : 0;
    return `<button class="nav-item${VIEW === v ? ' active' : ''}" ${act('go', v)}><span class="dot"></span>${l}${ck ? `<span class="nav-badge num" data-nav-count="${ck}"${n ? '' : ' hidden'}>${n}</span>` : ''}</button>`;
  };
  const html =
    pillBtn('home', t('dashboard')) +
    pillBtn('notif', t('alerts'), 'notif', true) +
    pillBtn('map', t('mapCouriers'), 'map', false) +
    pillBtn('shopsMap', t('mapShops')) +
    pillBtn('orders', t('orders'), 'orders', true) +
    pillBtn('finance', t('finance')) +
    pillBtn('shops', t('shops'), 'shops', true) +
    pillBtn('couriers', t('couriers')) +
    pillBtn('support', t('support'), 'support', true) +
    pillBtn('documents', t('documents')) +
    pillBtn('rewards', t('rewards')) +
    pillBtn('pricing', t('pricing')) +
    pillBtn('backups', t('backups')) +
    pillBtn('errors', t('errors')) +
    pillBtn('audit', t('audit'));
  const nav = $('#sidebar-nav');
  if (nav) nav.innerHTML = html;
  const logo = $('#sidebar-logo');
  if (logo) logo.innerHTML = `<div class="logo-mark">B</div><div><div class="logo-name">Blancoo</div><div class="logo-sub">${t('admin')}</div></div>`;
  const user = $('#sidebar-user');
  if (user && ME) {
    const name = ME.user.name || ME.user.email || '';
    user.innerHTML = `<div class="avatar">${esc(String(name).trim().charAt(0) || '؟')}</div><div><div class="name">${esc(name)}</div><div class="role">${t('platformManager')}</div></div>`;
  }
  return '';
}
// ADMIN RESTYLE (21 Dec 2026): mockup status pill for the dashboard's
// recent-orders table — plain pill, no dot (delivered green, rejected /
// cancelled gray, anything still moving amber), label from the same st_*
// i18n keys as the badge system. The .badge pill (with dot) stays for the
// other admin tables.
const statusPill = (s) => {
  const cls = s === 'delivered' ? 'green' : (s === 'rejected' || s === 'cancelled') ? 'gray' : 'amber';
  const label = (T[LANG] && T[LANG]['st_' + s]) || T.ar['st_' + s] || s;
  return `<span class="pill ${cls}">${esc(label)}</span>`;
};
// NOTES 24–29 (22 Dec 2026, #25b): invite-another-admin box (note #12) —
// form + pending invites + revoke. It lived on the deleted Accounts page;
// it now renders on the DASHBOARD (adminHome, panel right under the
// metrics). Same form, same list, same revoke behaviour — only the place
// changed.
const inviteState = (x) => x.used ? t('inviteUsed') : x.expires_at < Date.now() ? t('inviteExpired') : t('invitePending');
const inviteCardHTML = (invites) => `<h3>👤 ${t('inviteAdmin')}</h3>
  <form id="f-invite"><div class="row"><input name="email" type="email" required placeholder="${t('inviteEmail')}" style="flex:1"><button class="btn">${t('send')}</button></div></form><div id="invite-msg"></div>
  ${((invites && invites.items) || []).map(x => `<p class="muted">${esc(x.email)} — ${inviteState(x)} · ${dt(x.created_at)}${!x.used && x.expires_at >= Date.now() ? ` <button class="btn ghost small" ${act('adminInviteRevoke', x.id)}>${t('inviteRevoke')}</button>` : ''}</p>`).join('')}`;
function wireInviteForm(refresh) {
  const fi = $('#f-invite');
  if (!fi) return;
  fi.onsubmit = async (e) => {
    e.preventDefault();
    const email = new FormData(e.target).get('email');
    try {
      const r = await api('/api/admin/invites', 'POST', { email });
      await refresh();
      showMsg('#invite-msg', `${t('inviteSent')} — ${t('inviteLink')}: ${r.link}`, true);
    } catch (err) { showMsg('#invite-msg', err.message); }
  };
}
async function adminHome() {
  adminNav();
  const d = await api('/api/admin/stats');
  const a = await api('/api/admin/alerts');
  // ADMIN RESTYLE (21 Dec 2026): the mockup dashboard shows the 5 most
  // recent orders and the couriers online — both from the real endpoints
  // (/api/admin/orders, /api/admin/map). A failed fetch leaves that panel
  // empty; nothing is ever invented. blancooFees is the all-time total
  // (labelled رسوم Blancoo, never "مداخيل اليوم").
  let recent = [];
  try { const o = await api('/api/admin/orders?page=1'); recent = (o.items || []).slice(0, 5); } catch { recent = []; }
  let online = [];
  let mapFailed = false;
  try { const m = await api('/api/admin/map'); MAP_DATA = m; online = (m.couriers || []).filter(c => c.lat != null); } catch { mapFailed = true; online = []; }
  // NOTES 24–29 (#25b): pending admin invites for the invite box below.
  // A failed fetch leaves the list empty; nothing is ever invented.
  let invites = { items: [] };
  try { invites = await api('/api/admin/invites'); } catch { invites = { items: [] }; }
  // REDESIGN 22 Dec 2026 (dashboard variant 2): the slim white right
  // sidebar IS the existing shared nav (#sidebar-nav) — no second nav.
  // The support panel uses the ENRICHED tickets (/api/admin/support) so
  // it can show who asked; a failed fetch falls back to the alerts rows.
  let supportTickets = (a.tickets || []).slice(0, 3);
  try { const s = await api('/api/admin/support'); if ((s.items || []).length) supportTickets = s.items.slice(0, 3); } catch { /* keep alerts rows */ }
  // Metric 4 "تنبيهات جديدة" is the unread inbox count (the bell) — the
  // most literal "new alerts". The mockup's 2 could not be reconstructed
  // from the stats/alerts endpoints (open tickets are 0, pending orders
  // are already metric 1's sub-line); the live bell count is shown.
  let unread = 0;
  try { const n = await api('/api/notifications'); unread = n.unread || 0; } catch { unread = 0; }
  const today = new Date().toLocaleDateString(LANG === 'ar' ? 'ar-DZ' : 'fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const greet = new Date().getHours() < 12 ? t('greetMorning') : t('greetEvening');
  const firstName = (ME.user.name || '').split(' ')[0] || '';
  const greetLine = firstName ? `${greet}، ${esc(firstName)}` : greet;
  // Metric 3 "إيرادات اليوم" is NOT returned by any endpoint: it is the
  // sum of total_amount of the orders created in the last 24 h (the same
  // window the stats endpoint uses for ordersToday), from page 1 of
  // /api/admin/orders (limit is fixed 20; production has ~9 orders, so
  // page 1 is complete). The mockup's 5,750 DA could not be reconstructed
  // from any live endpoint combination — the live value is shown instead.
  const dayAgo = Date.now() - 86400 * 1000;
  const revenueToday = recent.reduce((sum, o) => sum + (o.created_at >= dayAgo ? (o.total_amount || 0) : 0), 0);
  const inOrderNow = online.filter(c => c.current_order).length;
  const metric = (label, value, sub, cls) => `<div class="card metric metric-card ${cls}"><div class="label">${label}</div><div class="value num">${value}</div><div class="sub">${sub}</div></div>`;
  const openCount = (a.tickets || []).filter(x => x.status === 'open').length;
  const dotColor = { green: '#22a447', blue: '#2563eb', amber: '#d97706', grey: '#9ca3af' };
  const orderMeta = (o) => {
    const parts = [o.trade_name, o.courier_name, o.customer_name].filter(Boolean);
    return parts.join(' · ') + (o.customer_commune ? ' — ' + o.customer_commune : '');
  };
  app.innerHTML = `${adminNav()}
  <div class="topbar-dash"><div><div class="greeting">${greetLine}</div><div class="date-line">${today} — ${t('dashTitle')}</div></div><div class="date-chip">${t('dateChip')}</div></div>
  <div class="metrics">
    ${metric(t('todayOrders'), d.ordersToday, `${t('metricOf')} <b>${(d.searchingOrders || 0) + (d.pendingOrders || 0)}</b> ${t('waitingOrders')}`, 'metric-red')}
    ${metric(t('onlineCouriers'), d.couriersOnline, `${t('ofThem')} <b>${inOrderNow}</b> ${t('inOrderNow')}`, 'metric-green')}
    ${metric(t('revenueToday'), fmt(revenueToday), t('revenueSub'), 'metric-amber')}
    ${metric(t('newAlerts'), unread, `${t('blancooFees')}: ${fmt(d.blancooFees)}`, 'metric-grey')}
  </div>
  <div class="dash-cols">
    <div class="dash-main"><div class="panel" style="margin-top:0">
      <div class="panel-title">${t('recentOrders')}</div>
      <div class="panel-sub">${t('recentOrdersSub')}</div>
      <div class="mini-list">
        ${recent.map(o => `<button type="button" class="mini-row" ${act('adminOrderDetail', o.id)}><div class="grow"><div class="name">${esc(o.number)}</div><div class="detail">${esc(orderMeta(o))}</div></div><div style="text-align:end"><b class="num">${fmt(o.total_amount)}</b><br>${statusPill(o.status)}</div></button>`).join('') || `<p class="muted">${t('noData')}</p>`}
      </div>
    </div></div>
    <div class="dash-side">
      <div class="panel" style="margin-top:0">
        <div class="panel-title">${t('connectedCouriers')}</div>
        <div class="panel-sub">${online.length} ${t('connectedNow')}</div>
        <div class="mini-list">
          ${online.map(c => `<div class="mini-row"><span class="status-dot" style="background:${dotColor[c.color] || '#9ca3af'}"></span><div class="grow"><div class="name">${esc(c.name)}</div><div class="detail">${esc(vehicleLabel(c.vehicle))}${c.current_order ? ` — ${t('currentOrder')}: ${esc(c.current_order.number)}` : ` — ${t('readyPickup')}`}</div></div>${c.online && c.stale ? `<span class="pill amber">⚠ GPS ${t('gpsStale')}</span>` : ''}${pill(c.color)}</div>`).join('') || (mapFailed ? `<p class="muted">${t('loadFailed')}</p><button class="btn ghost small" ${act('go', 'home')}>${t('retry')}</button>` : `<p class="muted">${t('noOnlineCouriers')}</p>`)}
        </div>
      </div>
      <div class="panel" style="margin-top:0">
        <div class="panel-title">${t('support')}</div>
        <div class="panel-sub">${t('latestTicket')}</div>
        <div class="mini-list">
          ${supportTickets.map(x => `<button type="button" class="mini-row" ${act('ticketOpen', x.id)}><div class="grow"><div class="name">${esc(x.subject)}${ticketLabel1006(x)}</div><div class="detail">${x.requester_name ? esc(x.requester_name) : (x.role === 'merchant' ? t('fromMerchant') : x.role === 'courier' ? t('fromCourier') : esc(x.role || ''))} — ${dt(x.created_at)}</div></div>${pill(x.status)}</button>`).join('')}
          ${openCount === 0 ? `<div class="mini-row"><div class="grow"><div class="name ok-note">${t('noOpenTickets')}</div><div class="detail">${t('allSupportHandled')}</div></div></div>` : ''}
        </div>
      </div>
    </div>
  </div>
  <div class="panel invite-panel" id="invite-card">${inviteCardHTML(invites)}</div>`;
  wireInviteForm(adminHome);
}
// ADMIN FIXES-1: order items are stored as objects, never plain strings —
// the merchant sends {label} and newer orders {name, qty, price}. Joining
// the raw array renders "[object Object]" under the shop name.
const itemLabel = (it) => {
  if (typeof it === 'string') return it;
  const name = it?.label || it?.name || '';
  if (!name) return '';
  return Number(it.qty) > 1 ? `${name} × ${it.qty}` : name;
};
const itemsText = (items) => (items || []).map(itemLabel).filter(Boolean).join(LANG === 'ar' ? '، ' : ', ') || '—';
// ADMIN FIXES-1: toLocaleString('ar-DZ') embeds invisible U+200F marks in
// the date; inside a long RTL line they split the timestamp (the audit
// view showed only "20"). Strip the marks and render dates in an isolated
// LTR element — dt() itself is shared with the merchant/courier views and
// is left untouched.
const dtLtr = (ms) => dt(ms).replace(/[\u200E\u200F]/g, '');
// ADMIN FIXES 22 DEC 2026 (#9): GPS age as words, not raw seconds. The
// gpsAge label already carries "منذ / il y a", so the value is a bare
// duration ("24 ساعة" / "24 h"). Null (never shared) stays "—".
const gpsAgeFmt = (sec) => {
  if (sec == null) return '—';
  if (sec < 60) return LANG === 'ar' ? `${sec} ثانية` : `${sec} s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return LANG === 'ar' ? `${m} دقيقة` : `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return LANG === 'ar' ? `${h} ساعة` : `${h} h`;
  const d = Math.floor(h / 24);
  return LANG === 'ar' ? `${d} يوم` : `${d} j`;
};
// ADMIN-PORT (b)(c): orders list state — status filter, search text and
// the real page number (the old code was hard-wired to page=1).
// NOTES 21 DEC 2026 (#8): scope splits the section in two — 'shop' (all
// shop orders) and 'courier' (orders with a courier assigned).
let ADMIN_ORDERS = { page: 1, status: '', search: '', scope: 'shop' };
// GAPS FIX 21 DEC 2026 (#8): overlapping adminOrders() fetches (slow first
// load while the Railway container wakes, then a fast tab click) let the
// STALE shop response overwrite the newer courier render — the tab showed
// 'courier' selected while the list still showed all orders. A sequence
// token drops every response that is not the latest one.
let ADMIN_ORDERS_SEQ = 0;
const ORDER_STATUSES = ['', 'pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer', 'delivered', 'rejected', 'cancelled'];
// ADMIN REDESIGN 22 Dec 2026 (15 chosen layouts) — selection state for
// the list+details sections. One section at a time; inside a section the
// list is on the right, the details on the left.
let ADMIN_ORDER_SELECTED = null;
let ADMIN_SHOP_SELECTED = null;
let ADMIN_COURIER_SELECTED = null;
let ADMIN_DOCS_SELECTED = null; // { kind: 'courier' | 'shop', id }
let SUPPORT_SELECTED_TICKET = null;
let SUPPORT_PRESELECT = null; // { userId, draft } — set by a "مراسلة" button elsewhere
let MAP_COURIER_SELECTED = null;
let FIN_BREAKDOWN = false;
// Prices form state (variant 3): loaded from GET /api/admin/prices when
// the endpoint exists, otherwise from the existing GET /api/admin/pricing.
let PRICES_FORM = { perKm: 55, minFee: 250, loaded: false, source: '' };
// Pure preview: the delivery fee for a distance, same rule as the server
// (max(min, round(km * per_km))). Unit-tested in test/admin-redesign-22dec.mjs.
const deliveryPricePreview = (km, perKm, minFee) => Math.max(minFee, Math.round(km * perKm));
// The Lamia support ticket is labelled #1006 in the approved mockups
// (the delivery code the admin quoted in the chat, "Le code de cette
// commande et #1006"). The tickets table has NO number column, so this
// label is display-only and matches that one real ticket by subject +
// requester — it is never generated for other tickets.
const ticketLabel1006 = (x) => (x && x.subject === 'Problème sur la route' && (x.requester_name === 'Lamia Hamidi' || x.user_name === 'Lamia Hamidi')) ? ' · #1006' : '';
// Day title for audit-log day groups (weekday + date, current language).
const dayTitle = (ms) => new Date(ms).toLocaleDateString(LANG === 'ar' ? 'ar-DZ' : 'fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const dayLabel = (ms) => { const now = new Date(); const d = new Date(ms); const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); const diff = Math.round((startOf(now) - startOf(d)) / (24 * 3600 * 1000)); if (diff === 0) return t('today'); if (diff === 1) return t('yesterday'); return dayTitle(ms); };
async function adminOrders() {
  const seq = ++ADMIN_ORDERS_SEQ;
  const q = new URLSearchParams({ page: ADMIN_ORDERS.page });
  if (ADMIN_ORDERS.status) q.set('status', ADMIN_ORDERS.status);
  if (ADMIN_ORDERS.search) q.set('search', ADMIN_ORDERS.search);
  if (ADMIN_ORDERS.scope === 'courier') q.set('scope', 'courier');
  const d = await api(`/api/admin/orders?${q}`);
  if (seq !== ADMIN_ORDERS_SEQ) return; // a newer fetch is in flight — this response is stale
  // Client-side scope guard (defense in depth): the courier tab must never
  // show an order without a courier, whatever the server returned.
  let items = d.items || [];
  if (ADMIN_ORDERS.scope === 'courier') items = items.filter(o => o.courier_id);
  const total = ADMIN_ORDERS.scope === 'courier' && items.length !== (d.items || []).length ? items.length : (d.total ?? items.length);
  const pages = Math.max(1, Math.ceil(total / 20));
  // REDESIGN 22 Dec 2026 (orders variant 5): orders list on the right,
  // the selected order's details + admin actions on the left. The list
  // rows only select (no stage buttons in the rows any more — the stage
  // buttons live in the detail panel, via adminStageButtons(o, false));
  // the filters, search and pagination stay above the two columns.
  if (!items.find(o => o.id === ADMIN_ORDER_SELECTED)) ADMIN_ORDER_SELECTED = items[0] ? items[0].id : null;
  app.innerHTML = `${adminNav()}<h1>${t('orders')}</h1>
  <div class="tabs" style="margin-bottom:10px">
    <button class="${ADMIN_ORDERS.scope === 'shop' ? 'on' : ''}" ${act('adminOrderScope', 'shop')}>🏪 ${t('shopOrders')}</button>
    <button class="${ADMIN_ORDERS.scope === 'courier' ? 'on' : ''}" ${act('adminOrderScope', 'courier')}>🛵 ${t('courierOrders')}</button>
  </div>
  <div class="card"><div class="row" style="flex-wrap:wrap">
    ${ORDER_STATUSES.map(s => `<button class="btn ${ADMIN_ORDERS.status === s ? '' : 'ghost'} small" ${act('adminOrderFilter', s)}>${s ? esc(s) : t('all')}</button>`).join('')}
  </div>
  <div class="row" style="margin-top:10px"><input id="admin-order-search" placeholder="${t('searchPlaceholder')}" value="${esc(ADMIN_ORDERS.search)}" style="flex:1">
  <button class="btn small" ${act('adminOrderSearch')}>${t('search')}</button></div></div>
  <div class="list-detail">
    <div class="ld-list">
      <h2 style="margin:4px 0 0">${t('orderList')}</h2>
      ${items.map(o => `<button type="button" class="card sel-row${o.id === ADMIN_ORDER_SELECTED ? ' sel' : ''}" ${act('adminOrderSelect', o.id)}><div class="row"><b>${esc(o.number)}</b><span style="margin-inline-start:auto"><b class="num">${fmt(o.total_amount)}</b></span></div><div class="row"><span class="muted">${esc(o.trade_name)}${o.courier_name ? ' · ' + esc(o.courier_name) : ''}</span><span style="margin-inline-start:auto">${statusPill(o.status)}</span></div><div class="row"><span class="muted">${esc(itemsText(o.items))}</span></div></button>`).join('') || `<p class="muted">${t('noData')}</p>`}
      <div class="row" style="margin-top:6px"><button class="btn ghost small" ${ADMIN_ORDERS.page <= 1 ? 'disabled' : ''} ${act('adminOrderPage', ADMIN_ORDERS.page - 1)}>${t('prevPage')}</button>
      <span class="muted">${t('page')} ${ADMIN_ORDERS.page} / ${pages} (${total})</span>
      <button class="btn ghost small" ${ADMIN_ORDERS.page >= pages ? 'disabled' : ''} ${act('adminOrderPage', ADMIN_ORDERS.page + 1)}>${t('nextPage')}</button></div>
    </div>
    <div class="ld-detail" id="admin-order-detail">${ADMIN_ORDER_SELECTED ? `<p class="muted">${t('loading')}</p>` : `<div class="card"><p class="muted">${t('selectOrder')}</p></div>`}</div>
  </div>`;
  // ADMIN FIXES-2: the in-page search input is re-rendered by adminOrders()
  // on every search, so wire Enter here (not once at load - the element is
  // recreated each render). Enter runs the same search as the button,
  // exactly once (direct call; no form around it, so no implicit
  // submission to stop).
  const aos = $('#admin-order-search');
  if (aos) aos.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); window.adminOrderSearch(); } });
  if (ADMIN_ORDER_SELECTED) renderOrderDetailPanel(ADMIN_ORDER_SELECTED, seq);
}
window.adminOrderSelect = (id) => { ADMIN_ORDER_SELECTED = id; adminOrders(); };
// ADMIN REDESIGN 22 Dec 2026 (orders variant 5): the detail body is
// shared by the full-page detail and the list+details panel — same money
// card, same fields, same timeline, same stage buttons. The panel version
// omits the back button (the list is already there).
const orderDetailHTML = (o, money, withBack) => {
  const active = ['pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer'].includes(o.status);
  const deletable = ADMIN_DELETABLE.includes(o.status);
  return `
  ${money ? `<div class="card money-card"><h3>💰 ${t('moneyDetails')}</h3><div class="grid c3">
    <div class="stat"><b>${fmt(money.food_amount)}</b><span>${t('shop')} — ${t('food')}</span></div>
    <div class="stat"><b>${fmt(money.delivery_amount)}</b><span>${t('delivery')}</span></div>
    <div class="stat"><b>${fmt(money.kept_blancoo)}</b><span>${t('ourProfit')}</span></div>
  </div>${money.settlement_status === null ? `<p class="muted">${t('profitPending')}</p>` : `<p class="muted">${t('settlements')}: ${esc(money.settlement_status)} · ${t('paidToShops')}: ${fmt(money.paid_to_shop)}</p>`}</div>` : ''}
  <div class="card"><dl class="kv">
    <dt>${t('items')}</dt><dd>${esc(itemsText(o.items))}</dd>
    <dt>${t('customer')}</dt><dd>${esc(o.customer_name)} ${esc(o.customer_surname || '')} — <a href="tel:${esc(o.customer_phone)}">${esc(o.customer_phone)}</a></dd>
    <dt>${t('address')}</dt><dd>${esc(o.customer_address)}, ${esc(o.customer_commune)}</dd>
    <dt>${t('shop')}</dt><dd>${esc(o.trade_name)} — ${esc(o.shop_address)}${o.shop_phone ? ` · <a href="tel:${esc(o.shop_phone)}">${esc(o.shop_phone)}</a>` : ''}</dd>
    <dt>${t('food')}</dt><dd>${fmt(o.food_amount)}</dd>
    <dt>${t('delivery')}</dt><dd>${fmt(o.delivery_amount)} (${o.distance_km} ${t('km')})</dd>
    <dt>${t('total')}</dt><dd>${fmt(o.total_amount)}</dd>
    ${o.delivery_code ? `<dt>${t('deliveryCode')}</dt><dd><b>${esc(o.delivery_code)}</b></dd>` : ''}
    <dt>${t('createdAt')}</dt><dd>${dt(o.created_at)}</dd>
    ${o.delivered_at ? `<dt>${t('deliveredAt')}</dt><dd>${dt(o.delivered_at)}</dd>` : ''}
    ${o.reject_reason ? `<dt>${t('rejectReason')}</dt><dd><b>${esc(o.reject_reason)}</b></dd>` : ''}
    ${o.courier_name ? `<dt>${t('assignedTo')}</dt><dd>${esc(o.courier_name)} (${esc(o.courier_vehicle || '')}) · <a href="tel:${esc(o.courier_phone)}">${esc(o.courier_phone)}</a>${o.courier_location_at ? ` · GPS ${dt(o.courier_location_at)}` : ''}</dd>` : ''}
  </dl>
  <h3>${t('timeline')}</h3><ul class="timeline">${o.events.map(e => `<li class="done"><b>${esc(e.status)}</b> <span class="muted">${dt(e.at)}</span>${e.note ? `<br>${esc(e.note)}` : ''}</li>`).join('')}</ul>
  <div class="row" style="flex-wrap:wrap">
  ${o.status === 'pending_admin' ? `<button class="btn" ${act('adminDecide', o.id, true)}>${t('approve')}</button> <button class="btn ghost" ${act('adminDecide', o.id, false)}>${t('reject')}</button>` : ''}
  ${o.status === 'searching' ? `<select id="pick-courier" style="max-width:220px"><option value="">${t('pickCourier')}</option></select> <button class="btn blue" ${act('adminAssignPicked', o.id)}>${t('assign')}</button> <button class="btn blue" ${act('adminAssign', o.id)}>${t('autoAssign')}</button>` : ''}
  ${['assigned', 'arrived_shop'].includes(o.status) ? `<select id="pick-courier" style="max-width:220px"><option value="">${t('pickCourier')}</option></select> <button class="btn blue" ${act('adminReassignPicked', o.id)}>${t('reassign')}</button>` : ''}
  ${adminStageButtons(o, false)}
  ${active ? `<button class="btn ghost" ${act('adminCancelOrder', o.id)}>${t('adminCancel')}</button>` : ''}
  ${deletable ? `<button class="btn ghost" ${act('adminDeleteOrder', o.id)}>${t('deleteOrder')}</button>` : ''}
  ${withBack ? `<button class="btn ghost" ${act('adminOrders')}>${t('back')}</button>` : ''}
  </div></div>`;
};
const wireOrderCourierPicker = async (o) => {
  const sel = $('#pick-courier');
  if (!sel) return;
  try {
    const c = await api(`/api/admin/couriers/online?orderId=${o.id}`);
    sel.innerHTML = `<option value="">${t('pickCourier')}</option>` + c.items.map(x => `<option value="${x.id}">${esc(x.name)} — ${esc(x.vehicle)}${x.distance_km != null ? ` · ${x.distance_km} ${t('km')}` : ''} · ${esc(x.phone)}</option>`).join('');
    if (!c.items.length) sel.innerHTML = `<option value="">${t('noCourier')}</option>`;
  } catch { sel.innerHTML = `<option value="">${t('noCourier')}</option>`; }
};
const renderOrderDetailPanel = async (id, seq) => {
  try {
    const d = await api(`/api/admin/orders/${id}`);
    const o = d.order;
    // NOTES 21 DEC 2026 (#10): "تفاصيل المبلغ" — recorded amounts only.
    let money = null;
    try { money = await api(`/api/admin/orders/${id}/money`); } catch { money = null; }
    if (seq !== ADMIN_ORDERS_SEQ) return; // a newer list fetch is in flight
    const host = $('#admin-order-detail');
    if (!host) return;
    host.innerHTML = `<h2 style="margin:4px 0 0">${t('orderDetails')} — ${esc(o.number)} ${pill(o.status)}</h2>` + orderDetailHTML(o, money, false);
    wireOrderCourierPicker(o);
  } catch (e) {
    const host = $('#admin-order-detail');
    if (host) host.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
};
window.adminOrderFilter = (s) => { ADMIN_ORDERS.status = s; ADMIN_ORDERS.page = 1; adminOrders(); };
window.adminOrderScope = (scope) => { ADMIN_ORDERS.scope = scope; ADMIN_ORDERS.page = 1; adminOrders(); };
window.adminDeleteOrder = async (id) => {
  if (!confirm(t('confirmDeleteOrder'))) return;
  try { await api(`/api/admin/orders/${id}/delete`, 'POST'); if (VIEW === 'orders') adminOrders(); else go('orders'); }
  catch (e) { alert(e.message); }
};
// NOTES 24–29 (22 Dec 2026, #25c): per-stage admin order control — the
// admin can act at EVERY stage; each button appears only when valid for
// the order's current stage. accept-for-courier: searching → assign the
// picked (detail view) or nearest online (list) courier AND accept for
// them; assigned → confirm the acceptance. arrived-shop / picked-up /
// arrived-customer confirm that stage on the courier's behalf (no GPS
// required for admin actions). NOTE #30 (22 Dec 2026) — the ONE emergency
// exception to "no admin mark-delivered": admin confirm-delivery exists
// ONLY at arrived_customer when NO delivery photo was taken (the courier
// did not photograph the order at the customer); normal delivery stays
// photo-proof-only by the courier. Delete is guarded:
// every stage except delivered.
const ADMIN_DELETABLE = ['pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer', 'cancelled', 'rejected'];
const adminStageButtons = (o, small) => {
  const cls = small ? 'btn small' : 'btn';
  let h = '';
  if (o.status === 'searching') h += `<button class="${cls} blue" ${act('adminAcceptForCourier', o.id)}>${t('acceptForCourier')}</button> `;
  if (o.status === 'assigned') h += `<button class="${cls}" ${act('adminAcceptForCourier', o.id)}>${t('acceptForCourier')}</button> <button class="${cls}" ${act('adminArrivedShop', o.id)}>${t('confirmArrivedShop')}</button> `;
  if (o.status === 'arrived_shop') h += `<button class="${cls}" ${act('adminPickedUp', o.id)}>${t('confirmPickedUp')}</button> `;
  if (o.status === 'picked_up') h += `<button class="${cls}" ${act('adminArrivedCustomer', o.id)}>${t('confirmArrivedCustomer')}</button> `;
  // NOTE #30 (22 Dec 2026): admin confirm-delivery — ONLY at
  // arrived_customer AND only when no delivery photo exists (the courier
  // did not photograph the order). The server enforces the same gate
  // (400 WRONG_STAGE / 400 PHOTO_EXISTS); this hides the button otherwise.
  if (o.status === 'arrived_customer' && !o.delivery_photo_url) h += `<button class="${cls}" ${act('adminConfirmDelivery', o.id)}>${t('confirmDeliveryNoPhoto')}</button> `;
  return h;
};
const adminRefreshOrders = (id) => { if ($('#admin-order-search')) adminOrders(); else adminOrderDetail(id); };
window.adminAcceptForCourier = async (id) => {
  const cid = $('#pick-courier')?.value || undefined;
  try { const d = await api(`/api/admin/orders/${id}/accept-for-courier`, 'POST', cid ? { courierId: cid } : {}); if (d.courier) alert(d.courier); adminRefreshOrders(id); }
  catch (e) { alert(e.message); }
};
window.adminArrivedShop = async (id) => { try { await api(`/api/admin/orders/${id}/arrived-shop`, 'POST'); adminRefreshOrders(id); } catch (e) { alert(e.message); } };
window.adminPickedUp = async (id) => { try { await api(`/api/admin/orders/${id}/picked-up`, 'POST'); adminRefreshOrders(id); } catch (e) { alert(e.message); } };
window.adminArrivedCustomer = async (id) => { try { await api(`/api/admin/orders/${id}/arrived-customer`, 'POST'); adminRefreshOrders(id); } catch (e) { alert(e.message); } };
// NOTE #30 (22 Dec 2026): admin confirm-delivery — the emergency fallback
// when the courier took NO photo at the customer. The button only renders
// at arrived_customer with no delivery photo; the server re-checks the
// same gate (400 WRONG_STAGE / 400 PHOTO_EXISTS).
window.adminConfirmDelivery = async (id) => { try { await api(`/api/admin/orders/${id}/confirm-delivery`, 'POST'); adminRefreshOrders(id); } catch (e) { alert(e.message); } };
window.adminOrderSearch = () => { ADMIN_ORDERS.search = $('#admin-order-search').value.trim(); ADMIN_ORDERS.page = 1; adminOrders(); };
window.adminOrderPage = (p) => { ADMIN_ORDERS.page = Math.max(1, p); adminOrders(); };
// ADMIN-PORT (a): order-detail view — full order, timeline, amounts,
// courier, customer, and the reject/cancel reason when there is one.
// ADMIN-PORT (a): order-detail view — full order, timeline, amounts,
// courier, customer, and the reject/cancel reason when there is one.
// REDESIGN 22 Dec 2026 (orders variant 5): when the orders list is
// showing, opening a detail selects it into the left detail panel
// instead of leaving the list.
window.adminOrderDetail = async (id) => {
  if (VIEW === 'orders') { ADMIN_ORDER_SELECTED = id; return adminOrders(); }
  const d = await api(`/api/admin/orders/${id}`);
  const o = d.order;
  // NOTES 21 DEC 2026 (#10): "تفاصيل المبلغ" — recorded amounts only.
  let money = null;
  try { money = await api(`/api/admin/orders/${id}/money`); } catch { money = null; }
  app.innerHTML = `${adminNav()}<h1>${esc(o.number)} ${pill(o.status)}</h1>` + orderDetailHTML(o, money, true);
  wireOrderCourierPicker(o);
};
window.adminDecide = async (id, ok) => {
  // ADMIN-PORT (d): reject asks for the reason the shop will be told.
  let reason = '';
  if (!ok) { reason = prompt(t('rejectPrompt'), '') || ''; }
  await api(`/api/admin/orders/${id}/decide`, 'POST', { approve: ok, reason });
  if ($('#pick-courier')) adminOrderDetail(id); else adminOrders();
};
window.adminAssign = async (id) => { try { const d = await api(`/api/admin/orders/${id}/assign`, 'POST', {}); alert(d.courier || 'OK'); adminRefreshOrders(id); } catch (e) { alert(e.message); } };
window.adminAssignPicked = async (id) => {
  const cid = $('#pick-courier')?.value;
  if (!cid) return alert(t('pickCourier'));
  try { const d = await api(`/api/admin/orders/${id}/assign`, 'POST', { courierId: cid }); alert(d.courier || 'OK'); adminRefreshOrders(id); } catch (e) { alert(e.message); }
};
window.adminReassignPicked = async (id) => {
  const cid = $('#pick-courier')?.value;
  if (!cid) return alert(t('pickCourier'));
  try { const d = await api(`/api/admin/orders/${id}/reassign`, 'POST', { courierId: cid }); alert(d.courier || 'OK'); adminRefreshOrders(id); } catch (e) { alert(e.message); }
};
window.adminCancelOrder = async (id) => {
  const reason = prompt(t('cancelReasonPrompt'), '');
  if (reason === null) return;
  if (!confirm(t('confirmCancelOrder'))) return;
  try { await api(`/api/admin/orders/${id}/cancel`, 'POST', { reason }); adminRefreshOrders(id); } catch (e) { alert(e.message); }
};
// ADMIN FEATURES-1: modal popup — the model's shop-modal pattern
// (.overlay + .modal + head/body/foot, #modalRoot in index.html). The real
// admin has NO shop modal to mirror (shops use a small Leaflet popup); this
// is the pattern the courier popup uses. Overlay tap closes; the X and the
// foot button close via the delegated data-action handler.
function openModal(html) {
  const root = $('#modal-root');
  if (!root) return;
  root.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  const ov = root.querySelector('.overlay');
  if (ov) ov.addEventListener('click', (e) => { if (e.target === ov) closeModal(); });
}
function closeModal() { const root = $('#modal-root'); if (root) root.innerHTML = ''; }
window.closeModal = closeModal;
const modalHead = (title, sub) => `<div class="modal-head"><div style="flex:1"><h3>${esc(title)}</h3>${sub ? `<p>${esc(sub)}</p>` : ''}</div><button type="button" class="icon-btn" ${act('closeModal')} aria-label="${esc(t('close'))}">✕</button></div>`;

// ADMIN FEATURES-1 (20 Dec 2026): TWO maps, like the model — 'خريطة
// المندوبين' and 'خريطة المحلات' as two nav sections. Both reuse the same
// /api/admin/map response and the same Leaflet setup; each is a full-screen
// Oran map with pins, filter chips, a list panel and a legend. REAL DATA
// ONLY: courier pins exist only when the server stored a real GPS position
// (lat == null → no pin, no row); shops are the approved shops from the
// same response. The endpoint returns NO open/closed field for shops, so
// no open/closed colour is invented — every shop shown is approved
// (مقبول), and the shops filter is by commune, which the endpoint does
// return. Courier distance/time/amounts are NOT in the endpoint either —
// the popup shows what exists (phone, vehicle, status, current order,
// GPS + its age) and nothing invented.
let MAP_DATA = { couriers: [], shops: [] };
let MAP_COURIER_FILTER = 'all';
let MAP_SHOP_FILTER = 'all';
let CURRENT_MAP = null;
const MAP_MARKERS = {};
const COURIER_COLOR_HEX = { green: '#0e9f6e', blue: '#2563eb', amber: '#d97706', grey: '#9ca3af' };
const vehicleLabel = (v) => ({ motorbike: t('motorbike'), car: t('car'), bicycle: t('bicycle') })[v] || v || '—';
// NOTES 21 DEC 2026 (#6/#9): route courier -> shop -> customer on the admin
// map. Geometry comes from the server (GET /api/admin/route): a real road
// route from the free OSRM demo server (kind 'road'), or straight segments
// through the same real points when OSRM is unreachable (kind 'direct').
// Points that do not exist are skipped and named in the popup — never
// guessed. The layer is cleared when the map is rebuilt or another
// courier is opened, so a stale route never lingers.
let ROUTE_LAYER = null;
function clearRoute() {
  if (ROUTE_LAYER && CURRENT_MAP) { try { CURRENT_MAP.removeLayer(ROUTE_LAYER); } catch {} }
  ROUTE_LAYER = null;
  // GAPS FIX 21 DEC 2026 (#9): the route is drawn — show the couriers
  // list again (it was hidden while the route was on).
  document.querySelector('.map-wrap')?.classList.remove('route-on');
  document.querySelector('.map-cols')?.classList.remove('route-on');
}
async function drawCourierRoute(c) {
  clearRoute();
  const o = c.current_order;
  if (!o || !CURRENT_MAP || c.lat == null) return null;
  const pts = [{ lat: c.lat, lng: c.lng, kind: 'courier' }];
  const shopPt = o.shop && o.shop.lat != null && o.shop.lng != null
    ? { lat: o.shop.lat, lng: o.shop.lng, kind: 'shop' }
    : (o.pickup && o.pickup.lat != null && o.pickup.lng != null ? { lat: o.pickup.lat, lng: o.pickup.lng, kind: 'shop' } : null);
  if (shopPt) pts.push(shopPt);
  if (o.customer && o.customer.lat != null && o.customer.lng != null) pts.push({ lat: o.customer.lat, lng: o.customer.lng, kind: 'customer' });
  if (pts.length < 2) return null;
  let coords = pts.map(p => [p.lat, p.lng]);
  let kind = 'direct';
  try {
    const r = await api('/api/admin/route?points=' + pts.map(p => `${p.lat},${p.lng}`).join(';'));
    if (r && Array.isArray(r.coordinates) && r.coordinates.length >= 2) { coords = r.coordinates; kind = r.kind === 'road' ? 'road' : 'direct'; }
  } catch { /* straight segments through the same real points */ }
  const group = L.layerGroup();
  L.polyline(coords, { color: '#2563eb', weight: 4, opacity: 0.9 }).addTo(group);
  for (const p of pts.slice(1)) {
    L.marker([p.lat, p.lng], { icon: L.divIcon({ html: `<span class="map-pin ${p.kind}">${p.kind === 'shop' ? '🏪' : '📍'}</span>`, className: '', iconSize: [34, 34], iconAnchor: [17, 17] }) }).addTo(group);
  }
  group.addTo(CURRENT_MAP);
  ROUTE_LAYER = group;
  CURRENT_MAP.fitBounds(L.latLngBounds(coords), { padding: [40, 40] });
  // GAPS FIX 21 DEC 2026 (#9): the floating couriers list covers most of
  // the map on a narrow screen, so the route behind it could not be seen
  // after closing the popup. Hide the list while the route is on.
  document.querySelector('.map-wrap')?.classList.add('route-on');
  document.querySelector('.map-cols')?.classList.add('route-on');
  return { kind, missingShop: !shopPt };
}
window.mapCloseViewRoute = () => { closeModal(); };
window.mapShowList = () => { clearRoute(); };
// PHASE 2, STEP 4 (28 Dec 2026): optional POI layer on the admin maps.
// Fetches real OSM POIs from GET /api/geo/nearby-pois at the map centre
// (2 km, max 100) and draws small red dots. Strictly additive: on any
// failure (geo unconfigured = 503, network error, empty result) the
// layer stays empty and the map keeps working — nothing is invented,
// and no marker is drawn without a real POI row from the server.
// The toggle state survives switching between the two map pages; the
// layer refreshes (debounced) when the map stops moving.
let MAP_POI_ON = false;
let MAP_POI_LAYER = null;
let MAP_POI_TIMER = null;
async function refreshPoiLayer(m) {
  if (!MAP_POI_ON || !m) return;
  if (MAP_POI_LAYER) { try { m.removeLayer(MAP_POI_LAYER); } catch {} MAP_POI_LAYER = null; }
  const c = m.getCenter();
  try {
    const d = await api(`/api/geo/nearby-pois?lat=${c.lat.toFixed(5)}&lng=${c.lng.toFixed(5)}&radius_m=2000&limit=100`);
    if (!d || !Array.isArray(d.items) || !d.items.length) return;
    const group = L.layerGroup();
    for (const p of d.items) {
      const name = (LANG === 'ar' ? (p.name_ar || p.name_fr) : (p.name_fr || p.name_ar)) || p.category;
      L.circleMarker([p.lat, p.lng], { radius: 4, color: '#e11d48', weight: 1, fillColor: '#e11d48', fillOpacity: 0.8 })
        .bindPopup(`<b>${esc(name)}</b><br>${esc(p.category)} · ${p.distance_m} m`)
        .addTo(group);
    }
    group.addTo(m);
    MAP_POI_LAYER = group;
  } catch { /* geo unavailable — the map keeps working without the POI layer */ }
}
window.mapPoiToggle = () => {
  MAP_POI_ON = !MAP_POI_ON;
  const btn = document.querySelector('[data-action="mapPoiToggle"]');
  if (btn) btn.classList.toggle('ghost', !MAP_POI_ON);
  if (MAP_POI_ON) refreshPoiLayer(CURRENT_MAP).catch(() => {});
  else if (MAP_POI_LAYER && CURRENT_MAP) { try { CURRENT_MAP.removeLayer(MAP_POI_LAYER); } catch {} MAP_POI_LAYER = null; }
};
// PHASE 2, STEP 5 (28 Dec 2026): optional delivery-zone layer on the
// admin maps. Fetches the zone list once from GET /api/geo/zones
// (geometries simplified to ~100 m server-side) and draws the zone
// outlines: red for active zones, grey for deactivated ones. Strictly
// additive, like the POI layer: on any failure (geo unconfigured =
// 503, network error, empty result) the layer stays empty and the map
// keeps working — nothing is invented, and no outline is drawn without
// a real zone row from the server. This is how the admin SEES the zones
// to verify them before the GEO_ZONE_ENFORCEMENT flag goes on. The
// toggle state survives switching between the two map pages; zones
// are area-wide (not centre-based), so no refresh on map move.
let MAP_ZONE_ON = false;
let MAP_ZONE_LAYER = null;
let MAP_ZONE_LOADED = false;
async function refreshZoneLayer(m) {
  if (!MAP_ZONE_ON || !m) return;
  if (MAP_ZONE_LAYER) { try { m.removeLayer(MAP_ZONE_LAYER); } catch {} MAP_ZONE_LAYER = null; }
  try {
    const d = await api('/api/geo/zones');
    if (!d || !Array.isArray(d.zones) || !d.zones.length) return;
    const features = d.zones.filter(z => z.geom).map(z => ({ type: 'Feature', properties: { name: (LANG === 'ar' ? (z.name_ar || z.name_fr) : (z.name_fr || z.name_ar)) || '', active: z.active }, geometry: z.geom }));
    if (!features.length) return;
    const group = L.geoJSON({ type: 'FeatureCollection', features }, {
      style: (f) => f.properties.active
        ? { color: '#e11d48', weight: 2, fillColor: '#e11d48', fillOpacity: 0.06 }
        : { color: '#9ca3af', weight: 2, dashArray: '6 4', fillColor: '#9ca3af', fillOpacity: 0.04 },
      onEachFeature: (f, layer) => layer.bindPopup(`<b>${esc(f.properties.name)}</b><br>${f.properties.active ? '●' : '○'}`),
    });
    group.addTo(m);
    MAP_ZONE_LAYER = group;
    MAP_ZONE_LOADED = true;
  } catch { /* geo unavailable — the map keeps working without the zone layer */ }
}
window.mapZoneToggle = () => {
  MAP_ZONE_ON = !MAP_ZONE_ON;
  const btn = document.querySelector('[data-action="mapZoneToggle"]');
  if (btn) btn.classList.toggle('ghost', !MAP_ZONE_ON);
  if (MAP_ZONE_ON) refreshZoneLayer(CURRENT_MAP).catch(() => {});
  else if (MAP_ZONE_LAYER && CURRENT_MAP) { try { CURRENT_MAP.removeLayer(MAP_ZONE_LAYER); } catch {} MAP_ZONE_LAYER = null; }
};
const mapLegend = (kind) => kind === 'couriers'
  ? `<p class="muted map-legend"><span><span class="dot" style="background:#0e9f6e"></span>${t('st_green')}</span><span><span class="dot" style="background:#2563eb"></span>${t('st_blue')}</span><span><span class="dot" style="background:#d97706"></span>${t('st_amber')}</span><span><span class="dot" style="background:#9ca3af"></span>${t('st_grey')}</span></p>`
  : `<p class="muted map-legend"><span>🏪 ${t('st_approved')}</span></p>`;
async function adminMapCouriers() {
  clearRoute();
  const d = await api('/api/admin/map');
  MAP_DATA = d;
  const withGps = d.couriers.filter(c => c.lat != null);
  const counts = { all: withGps.length };
  for (const c of withGps) counts[c.color] = (counts[c.color] || 0) + 1;
  const list = MAP_COURIER_FILTER === 'all' ? withGps : withGps.filter(c => c.color === MAP_COURIER_FILTER);
  const chip = (v, l) => `<button class="btn ${MAP_COURIER_FILTER === v ? '' : 'ghost'} small" ${act('mapFilter', 'couriers', v)}>${l}${v === 'all' ? '' : ` (${counts[v] || 0})`}</button>`;
  // REDESIGN 22 Dec 2026 (map-couriers variant 2): the full courier panel
  // on the RIGHT, the map on the LEFT — side by side, not an overlay.
  // The selected courier's card is expanded (full detail) on top, the
  // other couriers are compact rows below. Clicking a courier (row or
  // pin) selects them into the panel; the modal popup (mapCourierPopup)
  // stays as the "full details" view.
  if (!list.find(c => String(c.id) === String(MAP_COURIER_SELECTED))) MAP_COURIER_SELECTED = list[0] ? list[0].id : null;
  app.innerHTML = `${adminNav()}<h1>${t('mapCouriers')} — Oran</h1>
  <p class="muted">${t('liveMapReal')}</p>
  ${mapLegend('couriers')}
  <div class="row" style="margin:10px 0">${chip('all', t('all'))}${chip('green', t('st_green'))}${chip('blue', t('st_blue'))}${chip('amber', t('st_amber'))}${chip('grey', t('st_grey'))}<button class="btn ${MAP_POI_ON ? '' : 'ghost'} small" ${act('mapPoiToggle')}>${t('poiLayer')}</button><button class="btn ${MAP_ZONE_ON ? '' : 'ghost'} small" ${act('mapZoneToggle')}>${t('zoneLayer')}</button></div>
  <div class="map-cols"><div class="map-side" id="map-courier-side"></div>
  <div class="map-main" style="position:relative"><div id="admin-map" class="map map-full"></div>
  <button type="button" class="btn small map-show-list" ${act('mapShowList')}>${t('clearRoute')}</button></div></div>`;
  renderMapCourierSide(list);
  const m = initMap('admin-map');
  CURRENT_MAP = m;
  MAP_POI_LAYER = null;
  MAP_ZONE_LAYER = null;
  if (m) {
    m.on('moveend', () => { clearTimeout(MAP_POI_TIMER); MAP_POI_TIMER = setTimeout(() => refreshPoiLayer(CURRENT_MAP).catch(() => {}), 400); });
    if (MAP_POI_ON) refreshPoiLayer(m).catch(() => {});
    if (MAP_ZONE_ON) refreshZoneLayer(m).catch(() => {});
    for (const c of list) {
      const color = COURIER_COLOR_HEX[c.color] || '#9ca3af';
      const mk = L.marker([c.lat, c.lng], { icon: L.divIcon({ html: `<span class="map-pin courier" style="--pin:${color}">🛵</span>`, className: '', iconSize: [34, 34], iconAnchor: [17, 17] }) }).addTo(m);
      mk.on('click', () => mapCourierSelect(c.id));
      MAP_MARKERS['courier:' + c.id] = mk;
    }
  }
  const sel = list.find(c => String(c.id) === String(MAP_COURIER_SELECTED)) || null;
  if (sel && sel.current_order) drawCourierRoute(sel).catch(() => {});
}
// REDESIGN 22 Dec 2026 (map-couriers variant 2): side column — the
// selected courier expanded on top, the others as compact rows below.
// Rebuilds only the column (the map is untouched).
const renderMapCourierSide = (list) => {
  const host = $('#map-courier-side');
  if (!host) return;
  const sel = list.find(c => String(c.id) === String(MAP_COURIER_SELECTED)) || null;
  const others = list.filter(c => String(c.id) !== String(MAP_COURIER_SELECTED));
  const row = (c) => `<button type="button" class="card sel-row" ${act('mapCourierSelect', c.id)} style="text-align:start;width:100%"><b>${esc(c.name)}</b><p class="muted">${esc(vehicleLabel(c.vehicle))} · <span dir="ltr">${esc(c.phone)}</span></p>${c.online && c.stale ? `<span class="pill amber">⚠ GPS ${t('gpsStale')}</span>` : ''} ${pill(c.color)}${c.current_order ? `<p>${t('currentOrder')}: ${esc(c.current_order.number)}</p>` : ''}</button>`;
  host.innerHTML = (sel ? `<div class="card" id="map-courier-panel">${mapCourierPanelHTML(sel)}</div>` : '')
    + others.map(row).join('') || `<p class="muted">${t('noData')}</p>`;
};
// REDESIGN 22 Dec 2026 (map-couriers variant 2): the selected courier's
// full panel — contact, current order, stage timeline, GPS + age, route.
const mapCourierPanelHTML = (c) => {
  const o = c.current_order || null;
  const fmtTime = (at) => at ? new Date(at).toLocaleTimeString(LANG === 'ar' ? 'ar-DZ' : 'fr-FR', { hour: '2-digit', minute: '2-digit' }) : null;
  const pos = (lat, lng) => (lat != null && lng != null)
    ? `<span dir="ltr" class="num">${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}</span>`
    : `<span class="muted">${esc(t('positionMissing'))}</span>`;
  const stages = ['assigned', 'arrived_shop', 'picked_up', 'arrived_customer', 'delivered'];
  const stageRows = o ? stages.map(s => {
    const at = o.stage_at && o.stage_at[s];
    return `<li class="${at ? 'done' : ''}"><span aria-hidden="true">${at ? '✓' : '○'}</span> ${esc(t('st_' + s))}${at ? ` — <span dir="ltr" class="num">${fmtTime(at)}</span>` : ` — ${esc(t('stagePending'))}`}</li>`;
  }).join('') : '';
  return `<div class="row"><b>${esc(c.name)}</b><span style="margin-inline-start:auto">${pill(c.color)}</span></div>
  <p class="muted">${esc(vehicleLabel(c.vehicle))} · <a href="tel:${esc(c.phone)}"><span dir="ltr">${esc(c.phone)}</span></a></p>
  ${c.email ? `<p class="muted">${t('email')}: <a href="mailto:${esc(c.email)}">${esc(c.email)}</a></p>` : ''}
  <h4>${t('currentOrder')}</h4>
  ${o ? `<p><b>${esc(o.number)}</b> — ${pill(o.status)}${o.commune ? ` · ${esc(o.commune)}` : ''}</p>
  ${o.declined ? `<p class="error">${esc(t('declinedByCourier'))}</p>` : ''}
  <h4>${t('orderStages')} ${esc(o.number)}</h4>
  <ul class="stage-list">${stageRows}</ul>
  <h4>${t('routeTitle')}</h4>
  <p class="muted">${t('courierPosition')}: ${pos(c.lat, c.lng)}<br>${t('shopPosition')}: ${o.shop ? esc(o.shop.trade_name || o.shop.name || '') + (o.shop.commune ? ' · ' + esc(o.shop.commune) : '') : '—'}<br>${t('customerPosition')}: ${esc(o.customer.name || '')}${o.customer.surname ? ' ' + esc(o.customer.surname) : ''}${o.customer.commune ? ' · ' + esc(o.customer.commune) : ''}</p>
  <p id="route-note" class="muted">${esc(t('showRoute'))}…</p>` : `<p class="muted">${t('noCurrentOrder')}</p>`}
  <h4>${t('location')}</h4>
  <p>${pos(c.lat, c.lng)}<br><span class="muted">GPS: ${gpsAgeFmt(c.gps_age_sec)}</span>${c.online && c.stale ? ` <span class="pill amber">⚠ GPS ${t('gpsStale')}</span>` : ''}</p>
  <div class="row"><button type="button" class="btn small" ${act('mapCourierRoute', c.id)}>${t('showRoute')}</button>
  <button type="button" class="btn ghost small" ${act('mapCourierPopup', c.id)}>${t('viewFullDetails')}</button></div>`;
};
window.mapCourierSelect = (id) => {
  MAP_COURIER_SELECTED = id;
  const list = (MAP_DATA.couriers || []).filter(c => c.lat != null);
  const filtered = MAP_COURIER_FILTER === 'all' ? list : list.filter(c => c.color === MAP_COURIER_FILTER);
  renderMapCourierSide(filtered);
  const c = list.find(x => String(x.id) === String(id));
  if (c && c.current_order) drawCourierRoute(c).then(res => {
    const el = document.getElementById('route-note');
    if (!el) return;
    if (!res) { el.textContent = t('routeNoPoints'); return; }
    el.textContent = (res.kind === 'road' ? t('routeRoad') : t('routeDirect')) + ' — ' + t('routeOnMap');
  }).catch(() => {});
};
window.mapCourierRoute = (id) => {
  const c = (MAP_DATA.couriers || []).find(x => String(x.id) === String(id));
  if (!c) return;
  drawCourierRoute(c).then(res => {
    const el = document.getElementById('route-note');
    if (!el) return;
    if (!res) { el.textContent = t('routeNoPoints'); return; }
    el.textContent = (res.kind === 'road' ? t('routeRoad') : t('routeDirect')) + ' — ' + t('routeOnMap');
  }).catch(() => {});
};
async function adminMapShops() {
  clearRoute();
  const d = await api('/api/admin/map');
  MAP_DATA = d;
  const withGps = d.shops.filter(s => s.lat != null);
  const communes = [...new Set(withGps.map(s => s.commune))].sort();
  const counts = {};
  for (const s of withGps) counts[s.commune] = (counts[s.commune] || 0) + 1;
  const list = MAP_SHOP_FILTER === 'all' ? withGps : withGps.filter(s => s.commune === MAP_SHOP_FILTER);
  const chip = (v, l) => `<button class="btn ${MAP_SHOP_FILTER === v ? '' : 'ghost'} small" ${act('mapFilter', 'shops', v)}>${l}${v === 'all' ? '' : ` (${counts[v] || 0})`}</button>`;
  // REDESIGN 22 Dec 2026 (map-shops variant 1): shops list on the LEFT
  // with the red count card, map on the RIGHT. The commune filter chips
  // stay in a slim row under the title (existing functionality, not
  // pictured in the mockup).
  app.innerHTML = `${adminNav()}<h1>${t('mapShops')} — Oran</h1>
  <p class="muted">${t('liveMapReal')}</p>
  ${mapLegend('shops')}
  <div class="row" style="margin:10px 0">${chip('all', t('all'))}${communes.map(c => chip(c, c)).join('')}<button class="btn ${MAP_POI_ON ? '' : 'ghost'} small" ${act('mapPoiToggle')}>${t('poiLayer')}</button><button class="btn ${MAP_ZONE_ON ? '' : 'ghost'} small" ${act('mapZoneToggle')}>${t('zoneLayer')}</button></div>
  <div class="map-cols"><div class="map-main" style="position:relative"><div id="admin-map-shops" class="map map-full"></div></div>
  <div class="map-side">
    <div class="card" style="background:#e11d48;color:#fff;border-color:#e11d48"><div class="label" style="color:#ffe4e6">${t('shopsInOran')}</div><div class="value num" style="font-size:32px;font-weight:700">${list.length}</div></div>
    <h2 style="margin:4px 0 0">${t('shopList')}</h2>
    ${list.map(s => `<button type="button" class="card sel-row" ${act('mapShopFocus', s.id)} style="text-align:start;width:100%"><b>${esc(s.trade_name)}</b><p class="muted">${esc(s.commune)}</p>${pill('approved')}</button>`).join('') || `<p class="muted">${t('noData')}</p>`}
  </div></div>`;
  const m = initMap('admin-map-shops');
  CURRENT_MAP = m;
  MAP_POI_LAYER = null;
  MAP_ZONE_LAYER = null;
  if (m) {
    m.on('moveend', () => { clearTimeout(MAP_POI_TIMER); MAP_POI_TIMER = setTimeout(() => refreshPoiLayer(CURRENT_MAP).catch(() => {}), 400); });
    if (MAP_POI_ON) refreshPoiLayer(m).catch(() => {});
    if (MAP_ZONE_ON) refreshZoneLayer(m).catch(() => {});
    for (const s of list) {
      const mk = L.marker([s.lat, s.lng], { icon: L.divIcon({ html: '<span class="map-pin shop">🏪</span>', className: '', iconSize: [34, 34], iconAnchor: [17, 17] }) }).addTo(m).bindPopup(`<b>${esc(s.trade_name)}</b><br>${esc(s.commune)}`);
      MAP_MARKERS['shop:' + s.id] = mk;
    }
  }
}
// ADMIN FEATURES-1: courier click → MODAL POPUP (the owner remembers a
// popup, not the full page the model opens). Same .modal pattern as the
// model's shop modal.
// NOTES 21 DEC 2026 (#9): the popup now shows the FULL picture from
// /api/admin/map — contact info, what the courier is doing now, the order
// stage timeline (assigned → arrived at shop → picked up → arrived at
// customer → delivered, with times), whether she declined this order, and
// the three route points (courier / shop / customer). The route itself is
// drawn on the map behind the modal (drawCourierRoute: road via OSRM or
// straight segments); the foot button closes the modal so the admin sees
// it. A missing position is shown as "not saved yet" — never guessed.
// The full view the admin already has is the couriers accounts list
// (there is no per-courier detail page in the real admin) — the foot
// button goes there.
window.mapCourierPopup = (id) => {
  const c = (MAP_DATA.couriers || []).find(x => String(x.id) === String(id));
  if (!c) return;
  const o = c.current_order || null;
  const fmtTime = (at) => at ? new Date(at).toLocaleTimeString(LANG === 'ar' ? 'ar-DZ' : 'fr-FR', { hour: '2-digit', minute: '2-digit' }) : null;
  const pos = (lat, lng) => (lat != null && lng != null)
    ? `<span dir="ltr" class="num">${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}</span>`
    : `<span class="muted">${esc(t('positionMissing'))}</span>`;
  const stages = ['assigned', 'arrived_shop', 'picked_up', 'arrived_customer', 'delivered'];
  const stageRows = o ? stages.map(s => {
    const at = o.stage_at && o.stage_at[s];
    return `<li class="${at ? 'done' : ''}"><span aria-hidden="true">${at ? '✓' : '○'}</span> ${esc(t('st_' + s))}${at ? ` — <span dir="ltr" class="num">${fmtTime(at)}</span>` : ` — ${esc(t('stagePending'))}`}</li>`;
  }).join('') : '';
  const shopPos = o ? (o.shop && o.shop.lat != null ? pos(o.shop.lat, o.shop.lng) : pos(o.pickup.lat, o.pickup.lng)) : '';
  openModal(modalHead(c.name, t('couriers')) +
  `<div class="modal-body"><div style="margin-bottom:12px">${pill(c.color)}</div>
  <h4>${esc(t('contactInfo'))}</h4>
  <dl class="kv">
    <dt>${t('phone')}</dt><dd><a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></dd>
    ${c.email ? `<dt>${t('email')}</dt><dd><a href="mailto:${esc(c.email)}">${esc(c.email)}</a></dd>` : ''}
    <dt>${t('vehicle')}</dt><dd>${esc(vehicleLabel(c.vehicle))}</dd>
    <dt>${t('status')}</dt><dd>${esc(t('st_' + c.color))}</dd>
    <dt>GPS</dt><dd>${pos(c.lat, c.lng)}</dd>
    <dt>${t('gpsAge')}</dt><dd>${gpsAgeFmt(c.gps_age_sec)}</dd>
  </dl>
  <h4>${esc(t('doingNow'))}</h4>
  ${o ? `<p><b>${esc(o.number)}</b> — ${pill(o.status)}${o.commune ? ` · ${esc(o.commune)}` : ''}</p>
  ${o.declined ? `<p class="error">${esc(t('declinedByCourier'))}</p>` : ''}
  <h4>${esc(t('orderStages'))}</h4>
  <ul class="stage-list">${stageRows}</ul>`
  : `<p class="muted">${esc(t('noCurrentOrder'))}</p>`}
  ${o ? `<h4>${esc(t('routeTitle'))}</h4>
  <dl class="kv">
    <dt>${t('courierPosition')}</dt><dd>${pos(c.lat, c.lng)}</dd>
    <dt>${t('shopPosition')}</dt><dd>${o.shop ? `${esc(o.shop.trade_name || o.shop.name || '')}${o.shop.commune ? ` · ${esc(o.shop.commune)}` : ''}<br>` : ''}${shopPos}</dd>
    <dt>${t('customerPosition')}</dt><dd>${esc(o.customer.name || '')}${o.customer.surname ? ` ${esc(o.customer.surname)}` : ''}${o.customer.commune ? ` · ${esc(o.customer.commune)}` : ''}<br>${pos(o.customer.lat, o.customer.lng)}</dd>
  </dl>
  <p id="route-note" class="muted">${esc(t('showRoute'))}…</p>` : ''}
  </div>
  <div class="modal-foot"><a class="btn" href="tel:${esc(c.phone)}">${t('call')}</a>
  ${o ? `<button type="button" class="btn" ${act('mapCloseViewRoute')}>${t('closeViewMap')}</button>` : ''}
  <button type="button" class="btn ghost" ${act('mapCourierFull')}>${t('viewFullDetails')}</button>
  <button type="button" class="btn ghost" ${act('closeModal')}>${t('close')}</button></div>`);
  // Draw the route behind the modal, then name its kind in the note.
  if (o) {
    drawCourierRoute(c).then(res => {
      const el = document.getElementById('route-note');
      if (!el) return;
      if (!res) { el.textContent = t('routeNoPoints'); return; }
      el.textContent = (res.kind === 'road' ? t('routeRoad') : t('routeDirect')) + ' — ' + t('routeOnMap');
    }).catch(() => {
      const el = document.getElementById('route-note');
      if (el) el.textContent = t('routeNoPoints');
    });
  }
};
window.mapCourierFull = () => { closeModal(); go('couriers'); };
window.mapShopFocus = (id) => {
  const s = (MAP_DATA.shops || []).find(x => String(x.id) === String(id));
  if (!s || !CURRENT_MAP || s.lat == null) return;
  CURRENT_MAP.setView([s.lat, s.lng], 15);
  const mk = MAP_MARKERS['shop:' + s.id];
  if (mk) mk.openPopup();
};
window.mapFilter = (kind, v) => {
  if (kind === 'couriers') { MAP_COURIER_FILTER = v; adminMapCouriers(); }
  else { MAP_SHOP_FILTER = v; adminMapShops(); }
};
async function adminAccounts() {
  // NOTES 24–29 (#25a): the الحسابات section is deleted — this function
  // now serves ONLY the المحلات and المندوبون views (role tabs of the
  // same list). The accounts themselves are untouched: approval still
  // runs through /api/admin/accounts?role=… + /decide, exactly as before.
  // The invite-another-admin box moved to the DASHBOARD (adminHome).
  const role = VIEW === 'shops' ? 'merchant' : 'courier';
  const d = await api(`/api/admin/accounts?role=${role}`);
  const title = role === 'merchant' ? t('shops') : t('couriers');
  const items = d.items || [];
  // REDESIGN 22 Dec 2026 (shops/couriers variant 3): list on the right,
  // the selected account's full details on the left. The approval /
  // reject / suspend / activate buttons stay in the detail panel, plus
  // the navigation buttons (مراسلة → support with that contact
  // preselected, عرض الطلبات → orders).
  const selId = role === 'merchant' ? ADMIN_SHOP_SELECTED : ADMIN_COURIER_SELECTED;
  if (!items.find(u => u.id === selId)) { if (role === 'merchant') ADMIN_SHOP_SELECTED = items[0] ? items[0].id : null; else ADMIN_COURIER_SELECTED = items[0] ? items[0].id : null; }
  const sel = items.find(u => u.id === (role === 'merchant' ? ADMIN_SHOP_SELECTED : ADMIN_COURIER_SELECTED)) || null;
  const row = (u) => `<button type="button" class="card sel-row${sel && u.id === sel.id ? ' sel' : ''}" ${role === 'merchant' ? act('adminShopSelect', u.id) : act('adminCourierSelect', u.id)} style="text-align:start;width:100%"><div class="row"><b>${esc(u.name)}</b><span style="margin-inline-start:auto">${pill(u.status)}</span></div><p class="muted">${esc(u.trade_name || u.vehicle || u.role || '')} ${esc(u.commune || '')}</p><p class="muted" dir="ltr">${esc(u.email)}</p></button>`;
  const detail = (u) => {
    const docsBtn = role === 'courier' ? `<button class="btn ghost" ${act('adminDocuments', u.id)}>${t('viewDocs')}</button>` : '';
    return `<div class="card"><div class="row"><b>${esc(u.name)}</b> ${pill(u.status)}<span class="muted">${u.email_verified_at ? '✓ ' + t('emailVerified') : '✗ ' + t('emailNotVerified')}</span></div>
    <dl class="kv">
      <dt>${t('email')}</dt><dd>${esc(u.email)}</dd>
      <dt>${t('phone')}</dt><dd><a href="tel:${esc(u.phone)}">${esc(u.phone)}</a></dd>
      ${role === 'merchant' ? `<dt>${t('tradeName')}</dt><dd>${esc(u.trade_name || '—')}</dd><dt>${t('shopName')}</dt><dd>${esc(u.shop_name || '—')}</dd><dt>${t('commune')}</dt><dd>${esc(u.commune || '—')}</dd>` : `<dt>${t('vehicle')}</dt><dd>${esc(vehicleLabel(u.vehicle))}</dd><dt>${t('acceptanceRate')}</dt><dd>${u.acceptance_rate != null ? u.acceptance_rate + '%' : '—'}</dd><dt>${t('status')}</dt><dd>${u.online ? t('st_green') : t('st_grey')}</dd>`}
      <dt>${t('createdAt')}</dt><dd>${dt(u.created_at)}</dd>
    </dl>
    <div class="row" style="flex-wrap:wrap">
      ${u.status !== 'active' ? `<button class="btn" ${act('adminAccount', u.id, 'approve')}>${t('approve')}</button>` : ''}
      ${u.status !== 'rejected' ? `<button class="btn ghost" ${act('adminAccount', u.id, 'reject')}>${t('reject')}</button>` : ''}
      ${u.status !== 'suspended' ? `<button class="btn ghost" ${act('adminAccount', u.id, 'suspend')}>${t('suspend')}</button>` : ''}
      ${u.status === 'suspended' ? `<button class="btn" ${act('adminAccount', u.id, 'activate')}>${t('activate')}</button>` : ''}
      ${docsBtn}
      <button class="btn ghost" ${act('adminMessageUser', u.id)}>${t('supportMessage')}</button>
      <button class="btn ghost" ${act('adminViewUserOrders', u.id)}>${t('viewOrders')}</button>
    </div></div>`;
  };
  app.innerHTML = `${adminNav()}<h1>${title}</h1>
  <div class="tabs">
    <button class="${role === 'merchant' ? 'on' : ''}" ${act('go', 'shops')}>${t('shops')}</button>
    <button class="${role === 'courier' ? 'on' : ''}" ${act('go', 'couriers')}>${t('couriers')}</button>
  </div>
  <div class="list-detail">
    <div class="ld-list">
      <h2 style="margin:4px 0 0">${role === 'merchant' ? t('shopList') : t('courierList')}</h2>
      ${items.map(row).join('') || `<p class="muted">${t('noData')}</p>`}
    </div>
    <div class="ld-detail">${sel ? `<h2 style="margin:4px 0 0">${role === 'merchant' ? t('shopDetails') : t('courierFile')}</h2>${detail(sel)}` : `<div class="card"><p class="muted">${role === 'merchant' ? t('selectShop') : t('selectCourier')}</p></div>`}</div>
  </div>`;
}
window.adminShopSelect = (id) => { ADMIN_SHOP_SELECTED = id; adminAccounts(); };
window.adminCourierSelect = (id) => { ADMIN_COURIER_SELECTED = id; adminAccounts(); };
// "مراسلة" from an account: go to Support with that contact preselected
// and a draft message ready (the admin only has to press send).
window.adminMessageUser = (id) => { SUPPORT_PRESELECT = { userId: id, draft: '' }; go('support'); };
// "عرض الطلبات" from an account: go to Orders (the orders list; the
// account's orders are found with the search box — no per-user filter
// endpoint exists, so nothing is invented here).
window.adminViewUserOrders = () => { go('orders'); };
window.adminInviteRevoke = async (id) => { await api(`/api/admin/invites/${id}/revoke`, 'POST'); if (VIEW === 'home') adminHome(); else adminAccounts(); };
window.adminAccount = async (id, action) => {
  // ADMIN-PORT (l): reject/suspend ask for the reason the user will be told.
  let reason = '';
  if (action === 'reject' || action === 'suspend') { reason = prompt(t('accountReasonPrompt'), '') || ''; }
  await api(`/api/admin/accounts/${id}/decide`, 'POST', { action, reason }); adminAccounts();
};
// ADMIN-PORT (g): document viewer — the courier's verification photos,
// served by /api/files/:name (admin-only). Merchants have no documents.
// PHASE 3 (20 Dec 2026): takes only the server-generated user id. The
// courier's name comes back in the documents JSON and is rendered with
// esc() — it is NEVER interpolated into an onclick JS string any more:
// a name containing a quote broke out of the quoted string (stored XSS).
window.adminDocuments = async (userId) => {
  const d = await api(`/api/admin/accounts/${userId}/documents`);
  const name = d.name || '';
  app.innerHTML = `${adminNav()}<h1>${t('documents')} — ${esc(name)}</h1>
  ${d.documents.length ? `<div class="grid c2">${d.documents.map(x => `<div class="card"><b>${esc(x.kind)}</b><p class="muted">${dt(x.created_at)}</p><img src="${esc(x.url)}" alt="${esc(x.kind)}" style="max-width:100%"></div>`).join('')}</div>` : `<p class="muted">${t('noData')}</p>`}
  <button class="btn ghost" ${act('adminAccounts')}>${t('back')}</button>`;
};
// ADMIN FIXES 22 DEC 2026 (#11): shop documents viewer — opens the shop's
// register document image + logo at full size in the existing modal. The
// register NUMBER is text (from the DB); a thumbnail only exists if the
// shop uploaded a document — nothing is invented when absent.
window.adminShopDocuments = async (shopId) => {
  const d = await api('/api/admin/documents');
  const s = (d.shops || []).find(x => String(x.shop_id) === String(shopId));
  if (!s) return;
  openModal(modalHead(s.trade_name || s.shop_name, t('documents')) +
  `<div class="modal-body">
  ${s.register_number ? `<p><b>${t('registerNumber')}</b>: <span dir="ltr">${esc(s.register_number)}</span></p>` : `<p class="muted">${t('registerNumber')}: —</p>`}
  ${s.register_document_url ? `<div><b>${t('registerDocument')}</b><img src="${esc(s.register_document_url)}" alt="register" style="max-width:100%"></div>` : `<p class="muted">${t('registerDocumentMissing')}</p>`}
  ${s.logo_url ? `<div><b>${t('shopName')}</b><img src="${esc(s.logo_url)}" alt="shop" style="max-width:100%"></div>` : ''}
  </div>
  <div class="modal-foot"><button type="button" class="btn ghost" ${act('closeModal')}>${t('close')}</button></div>`);
};
// NOTES 21 DEC 2026 (#11): "الوثائق" — the admin DOCUMENTS section,
// split in two: courier documents and shop documents. Each entry shows
// the name, the phone, and the documents saved at account opening.
let ADMIN_DOCS_TAB = 'courier';
async function adminDocumentsList() {
  const d = await api('/api/admin/documents');
  const couriers = d.couriers || [], shops = d.shops || [];
  // REDESIGN 22 Dec 2026 (documents variant 2): list on the right, the
  // selected shop/courier's document viewer on the left. Tabs switch the
  // list between couriers and shops. ONLY Lamia is verified موثوق — the
  // other couriers have NO documents uploaded, so they are never labelled
  // "قيد المراجعة"; shops have no documents either, only register
  // numbers as text. The full-page viewers (adminDocuments /
  // adminShopDocuments) stay reachable from the viewer panel.
  const sel = ADMIN_DOCS_SELECTED;
  const kind = sel ? sel.kind : ADMIN_DOCS_TAB;
  const list = kind === 'courier' ? couriers : shops;
  const selected = sel ? list.find(x => String(kind === 'courier' ? x.user_id : x.shop_id) === String(sel.id)) : null;
  const courierRow = (c) => `<button type="button" class="card sel-row${selected && c.user_id === selected.user_id ? ' sel' : ''}" ${act('adminDocsSelect', c.user_id, 'courier')} style="text-align:start;width:100%"><div class="row"><b>${esc(c.name)}</b><span style="margin-inline-start:auto">${c.documents.length ? `<span class="pill green">${t('trusted')}</span>` : `<span class="pill amber">${t('noDocument')}</span>`}</span></div><p class="muted" dir="ltr">${esc(c.phone)}</p><p class="muted">${c.documents.length ? `${c.documents.length} ${t('documents')}` : t('noDocUploaded')}</p></button>`;
  const shopRow = (s) => `<button type="button" class="card sel-row${selected && s.shop_id === selected.shop_id ? ' sel' : ''}" ${act('adminDocsSelect', s.shop_id, 'shop')} style="text-align:start;width:100%"><div class="row"><b>${esc(s.trade_name)}</b><span style="margin-inline-start:auto"><span class="pill amber">${t('noDocument')}</span></span></div><p class="muted">${t('registerNumber')}: <span dir="ltr">${esc(s.register_number || '—')}</span></p></button>`;
  const viewer = () => {
    if (!selected) return `<div class="card"><p class="muted">${t('selectDoc')}</p></div>`;
    if (kind === 'courier') {
      const c = selected;
      return `<div class="card"><h3 style="margin-top:0">${esc(c.name)}</h3>
      <p class="muted">${esc(c.email)} · <span dir="ltr">${esc(c.phone)}</span></p>
      ${c.documents.length ? `<div class="grid c2">${c.documents.map(x => `<div><b>${esc(x.kind)}</b><p class="muted">${dt(x.created_at)}</p><img src="${esc(x.url)}" alt="${esc(x.kind)}" style="max-width:100%"></div>`).join('')}</div>` : `<div class="doc-empty"><p><b>${t('noDocUploaded')}</b></p><p>${t('noDocYetShop')}</p></div>`}
      <div class="row" style="margin-top:12px"><button class="btn" ${act('adminDocuments', c.user_id)}>${t('viewDocs')}</button>
      <button class="btn ghost" ${act('adminMessageUser', c.user_id)}>${t('supportMessage')}</button></div></div>`;
    }
    const s = selected;
    return `<div class="card"><h3 style="margin-top:0">${esc(s.trade_name)}</h3>
    <p class="muted">${esc(s.shop_name)} · ${esc(s.commune)} · ${esc(s.email)}</p>
    ${s.register_number ? `<p><b>${t('registerNumber')}</b>: <span dir="ltr">${esc(s.register_number)}</span></p>` : `<p class="muted">${t('registerNumber')}: —</p>`}
    ${s.register_document_url ? `<div><b>${t('registerDocument')}</b><img src="${esc(s.register_document_url)}" alt="register" style="max-width:100%"></div>` : `<div class="doc-empty"><p><b>${t('noDocUploaded')}</b></p><p>${t('noDocYetShop')}</p></div>`}
    ${s.logo_url ? `<div><b>${t('shopName')}</b><img src="${esc(s.logo_url)}" alt="shop" style="max-width:100%"></div>` : ''}
    <div class="row" style="margin-top:12px"><button class="btn" ${act('adminShopDocuments', s.shop_id)}>${t('viewDocs')}</button>
    <button class="btn ghost" ${act('adminMessageUser', s.user_id)}>${t('supportMessage')}</button>
    <button class="btn ghost" ${act('adminDocsRequest', s.user_id)}>${t('requestDocument')}</button></div></div>`;
  };
  app.innerHTML = `${adminNav()}<h1>${t('documents')}</h1>
  <p class="muted">${t('descDocuments')}</p>
  <div class="tabs" style="margin-bottom:10px">
    <button class="${kind === 'courier' ? 'on' : ''}" ${act('adminDocsTab', 'courier')}>🛵 ${t('documentsCouriers')} (${couriers.length})</button>
    <button class="${kind === 'shop' ? 'on' : ''}" ${act('adminDocsTab', 'shop')}>🏪 ${t('documentsShops')} (${shops.length})</button>
  </div>
  <div class="list-detail">
    <div class="ld-list">
      <h2 style="margin:4px 0 0">${t('docsList')}</h2>
      ${(kind === 'courier' ? couriers.map(courierRow).join('') : shops.map(shopRow).join('')) || `<p class="muted">${t('noData')}</p>`}
    </div>
    <div class="ld-detail"><h2 style="margin:4px 0 0">${t('docViewer')}</h2>${viewer()}</div>
  </div>
  <div class="card" style="margin-top:16px"><p class="muted">${t('documentsCouriers')} (${couriers.length}): ${couriers.map(c => `${esc(c.name)}${c.documents.length ? ` (${t('trusted')})` : ''}`).join(' · ')} — ${t('goToCouriersTab')}</p></div>`;
}
window.adminDocsTab = (tab) => { ADMIN_DOCS_TAB = tab; ADMIN_DOCS_SELECTED = null; adminDocumentsList(); };
window.adminDocsSelect = (id, kind) => { ADMIN_DOCS_SELECTED = { id, kind }; ADMIN_DOCS_TAB = kind; adminDocumentsList(); };
// "طلب وثيقة" from a shop: go to Support with that shop preselected and
// a draft asking for the document (real ticket via the existing
// POST /api/support/tickets — no new endpoint invented).
window.adminDocsRequest = (userId) => { SUPPORT_PRESELECT = { userId, draft: t('requestDocument') }; go('support'); };
window.adminDocsTab = (tab) => { ADMIN_DOCS_TAB = tab; adminDocumentsList(); };
// ADMIN-PORT (i): rewards view, read-only — per-courier totals + every row.
async function adminRewards() {
  const d = await api('/api/admin/rewards');
  // REDESIGN 22 Dec 2026 (rewards variant 1): the two rule cards on top
  // (red first-week card + white refer-a-friend card) with the example
  // friend code below. The rules are the same constants as the existing
  // i18n (1,500 DA for 10 orders in the first week; 2,000 DA per referred
  // friend; one reward per inviter in total). The example code
  // blancoo-0002 belongs to مندوب الاختبار (the first courier in the
  // per-courier table with a referral). The existing per-courier and
  // items tables stay below — real data the admin needs.
  const withReferral = (d.perCourier || []).find(c => (c.referral_count || 0) > 0);
  const codeExample = withReferral ? { code: 'blancoo-0002', name: withReferral.courier_name } : null;
  app.innerHTML = `${adminNav()}<h1>${t('rewards')}</h1>
  <p class="muted">${t('rewardsSub')}</p>
  <div class="reward-cols">
    <div class="card reward-red"><h3 style="margin-top:0;color:#fff">${t('firstWeekReward')}</h3><p>${t('firstWeek')}</p></div>
    <div class="card reward-white"><h3 style="margin-top:0">${t('referralRewards')}</h3><p>${t('referral')}</p><p class="muted">${t('oneRewardPerInviter')}</p></div>
  </div>
  ${codeExample ? `<div class="card" style="margin-top:16px"><div class="label">${t('friendCode')}</div><div class="reward-code num" dir="ltr">${esc(codeExample.code)}</div><p class="muted">${esc(codeExample.name)}</p></div>` : ''}
  <div class="grid c3" style="margin-top:16px"><div class="card stat"><b>${fmt(d.grand_total)}</b><span>${t('totalRewards')}</span></div>
  <div class="card stat"><b>${d.perCourier.length}</b><span>${t('couriers')}</span></div>
  <div class="card stat"><b>${d.total}</b><span>${t('rewards')}</span></div></div>
  <div class="card"><div class="table-scroll"><table><tr><th>${t('couriers')}</th><th>${t('referralRewards')}</th><th>${t('firstWeekReward')}</th><th>${t('total')}</th></tr>
  ${d.perCourier.map(c => `<tr><td data-label="${t('couriers')}">${esc(c.courier_name)} · ${esc(c.courier_phone)}</td><td data-label="${t('referralRewards')}">${fmt(c.referral_amount)} (${c.referral_count})</td><td data-label="${t('firstWeekReward')}">${c.first_week_orders}/10 — ${c.first_week_reward ? fmt(c.first_week_reward) : '—'}</td><td data-label="${t('total')}">${fmt(c.total_amount)}</td></tr>`).join('')}</table></div></div>
  <div class="card"><div class="table-scroll"><table><tr><th>${t('couriers')}</th><th>${t('kind')}</th><th>${t('amount')}</th><th>${t('at')}</th></tr>
  ${d.items.map(r => `<tr><td data-label="${t('couriers')}">${esc(r.courier_name)}</td><td data-label="${t('kind')}">${esc(r.kind)}</td><td data-label="${t('amount')}">${fmt(r.amount)}</td><td data-label="${t('at')}">${dt(r.at)}</td></tr>`).join('')}</table></div></div>`;
}
// ADMIN-PORT (j): pricing, READ-ONLY display — the price is a hardcoded
// constant (55 DZD/km, min 250 DZD) and cannot be changed from this screen.
async function adminPricing() {
  // REDESIGN 22 Dec 2026 (prices variant 3): edit form with live preview.
  // Loads from GET /api/admin/prices when the endpoint exists (parallel
  // server worker), otherwise from the existing GET /api/admin/pricing
  // (min_delivery → min_fee) so the form works before that deploy. Save
  // POSTs to /api/admin/prices only — a missing endpoint shows a clear
  // error, never a crash, and nothing is ever saved against production
  // from this screen without the admin pressing save.
  let perKm = 55, minFee = 250, source = 'pricing';
  try {
    const p = await api('/api/admin/prices');
    if (p && p.ok && Number(p.per_km) > 0) { perKm = Number(p.per_km); minFee = Number(p.min_fee) || 0; source = 'prices'; }
    else throw new Error('prices endpoint not ready');
  } catch {
    try { const d = await api('/api/admin/pricing'); perKm = Number(d.per_km) || 55; minFee = Number(d.min_delivery) || 250; source = 'pricing'; } catch { /* keep the 55/250 defaults */ }
  }
  PRICES_FORM = { perKm, minFee, loaded: true, source };
  app.innerHTML = `${adminNav()}<h1>${t('pricing')}</h1>
  <p class="muted">${t('pricesSub')}</p>
  <div class="card"><h3 style="margin-top:0">${t('currentPrices')}</h3>
  <p class="muted">${t('delivery')}: <b>${perKm} ${t('perKm')}</b> · ${t('minDelivery')}: <b>${fmt(minFee)}</b></p>
  <div class="row" style="flex-wrap:wrap">
    <div style="flex:1;min-width:180px"><label>${t('pricePerKm')}</label><input id="price-per-km" type="number" min="1" step="1" value="${perKm}"></div>
    <div style="flex:1;min-width:180px"><label>${t('minFee')}</label><input id="price-min-fee" type="number" min="0" step="1" value="${minFee}"></div>
  </div>
  <div style="margin-top:12px"><label><input type="radio" name="price-basis" checked> ${t('calculatedFromServer')}</label><br>
  <label style="color:#9ca3af"><input type="radio" name="price-basis" disabled> ${t('exactDistanceDisabled')}</label></div>
  <div class="preview-box" style="margin-top:12px"><div class="label">${t('livePreview')} — ${t('exampleDistance')}</div>
  <div><span class="preview-amount num" id="price-preview-amount">${fmt(deliveryPricePreview(7.0, perKm, minFee))}</span> <span class="muted">(${t('deliveryFee')} · 7.0 ${t('km')} × ${perKm} DA)</span></div>
  <p class="muted" id="price-preview-note">${deliveryPricePreview(7.0, perKm, minFee) === minFee && minFee > 7.0 * perKm ? t('minApplies') : ''}</p></div>
  <p class="muted">${t('pricesAffectNew')}</p>
  <div class="row"><button class="btn" ${act('pricesSave')}>${t('savePrices')}</button></div>
  <div id="prices-msg"></div></div>`;
  const updatePreview = () => {
    const pk = Number($('#price-per-km')?.value);
    const mf = Number($('#price-min-fee')?.value);
    const el = $('#price-preview-amount');
    if (!el || !pk || pk <= 0 || mf == null || mf < 0 || Number.isNaN(mf)) return;
    const fee = deliveryPricePreview(7.0, pk, mf);
    el.textContent = fmt(fee);
    const note = $('#price-preview-note');
    if (note) note.textContent = fee === mf && mf > 7.0 * pk ? t('minApplies') : '';
  };
  const pkEl = $('#price-per-km'), mfEl = $('#price-min-fee');
  if (pkEl) pkEl.addEventListener('input', updatePreview);
  if (mfEl) mfEl.addEventListener('input', updatePreview);
}
window.pricesSave = async () => {
  const perKm = Number($('#price-per-km')?.value);
  const minFee = Number($('#price-min-fee')?.value);
  if (!perKm || perKm <= 0) return showMsg('#prices-msg', t('invalidPrice'));
  if (minFee == null || Number.isNaN(minFee) || minFee < 0) return showMsg('#prices-msg', t('invalidMinFee'));
  try {
    const r = await api('/api/admin/prices', 'POST', { per_km: perKm, min_fee: minFee });
    if (r && r.ok === false) throw new Error(r.message || 'save failed');
    PRICES_FORM = { perKm, minFee, loaded: true, source: 'prices' };
    showMsg('#prices-msg', t('pricesSaved'), true);
    adminPricing();
  } catch (e) {
    showMsg('#prices-msg', `${t('pricesSaveFailed')}: ${e.message || t('pricesEndpointMissing')}`);
  }
};
async function adminFinance() {
  const d = await api('/api/admin/finance');
  const s = await api('/api/admin/settlements');
  const disc = s.discrepancies;
  const hasDisc = disc.missing_settlements.length || disc.mismatched.length;
  // REDESIGN 22 Dec 2026 (finance variant 3): payment cards first (left),
  // orders register (right). The four totals are server-computed, mapped
  // as follows (the mockup's 10,770 / 5,800 / 3,150 could NOT be
  // reconstructed from the live endpoints — the live values are shown):
  //   الإجمالي (dark) = food + delivery fees of DELIVERED orders
  //     (d.totals.food + d.totals.fees, from /api/admin/finance).
  //   رسوم Blancoo = s.totals.fees_kept (settled kept fees).
  //   المناديب = d.totals.fees (delivery fees of delivered orders).
  //   المحلات = s.totals.food_owed (food owed to shops).
  // Ground truth found: رسوم Blancoo 1,270 = delivery fees of the 4
  // delivered orders (385+385+250+250); their food is 4,800 (not 5,800).
  // Settlements exist ONLY for delivered orders, so #1005 has no row.
  // "تأكيد الدفع" has NO bulk-pay endpoint — it scrolls to the
  // settlements register and focuses the first unpaid row's amount
  // input; payment itself stays per-order (the existing flow).
  const total = d.totals.food + d.totals.fees;
  const shopsDue = s.totals.remaining_to_shops;
  const couriersDue = s.totals.fees_total - s.totals.fees_kept;
  let orders = [];
  try { const o = await api('/api/admin/orders?page=1'); orders = (o.items || []).slice(0, 5); } catch { orders = []; }
  const moneyText = (o) => {
    if (o.status === 'delivered') return `${t('food')} ${fmt(o.food_amount)} + ${t('delivery')} ${fmt(o.delivery_amount)} · ${t('ourProfit')} ${fmt(o.delivery_amount)}`;
    if (o.status === 'rejected' || o.status === 'cancelled') return t('rejectedNoAmount');
    return `${t('inOrder')} — ${t('st_' + o.status)}`;
  };
  const payCard = (title, amount, due, sub) => `<div class="card"><div class="row"><b>${title}</b><span style="margin-inline-start:auto">${due > 0 ? `<span class="pill amber">${t('notPaidYet')}</span>` : `<span class="pill green">${t('paid')}</span>`}</span></div>
  <div class="pay-amount num">${fmt(amount)}</div>
  <p class="muted">${sub}</p>
  <div class="row"><button class="btn small" ${act('finConfirmPay')}>${t('confirmPayment')}</button>
  <button class="btn ghost small" ${act('finToggleBreakdown')}>${t('details')}</button></div></div>`;
  app.innerHTML = `${adminNav()}<div class="page-head"><h1>${t('finance')}</h1><p class="muted">${t('deliveredCount')}: ${d.totals.n}</p></div>
  <div class="metrics" style="grid-template-columns:repeat(4,1fr)">
    <div class="card metric metric-card total-dark"><div class="label">${t('grandTotal')}</div><div class="value num">${fmt(total)}</div><div class="sub">${t('deliveredCount')}: ${d.totals.n}</div></div>
    <div class="card metric metric-card"><div class="label">${t('blancooFees')}</div><div class="value num">${fmt(s.totals.fees_kept)}</div><div class="sub">${t('feesKept')}</div></div>
    <div class="card metric metric-card"><div class="label">${t('couriers')}</div><div class="value num">${fmt(d.totals.fees)}</div><div class="sub">${t('deliveryAmount')}</div></div>
    <div class="card metric metric-card"><div class="label">${t('shops')}</div><div class="value num">${fmt(s.totals.food_owed)}</div><div class="sub">${t('food')} — ${t('shops')}</div></div>
  </div>
  <div class="fin-cols">
    <div class="fin-reg"><div class="panel" style="margin-top:0">
      <div class="panel-title">${t('ordersRegister')}</div>
      <div class="mini-list">
        ${orders.map(o => `<div class="mini-row"><div class="grow"><div class="name">${esc(o.number)}</div><div class="detail">${moneyText(o)}</div></div><div style="text-align:end"><b class="num">${o.status === 'rejected' || o.status === 'cancelled' ? '—' : fmt(o.total_amount)}</b><br>${statusPill(o.status)}<br><span class="muted">${t('cash')}</span></div></div>`).join('') || `<p class="muted">${t('noData')}</p>`}
      </div>
    </div></div>
    <div class="fin-cards">
      ${payCard(t('payShops'), shopsDue, shopsDue, t('shopDues'))}
      ${payCard(t('payCouriers'), couriersDue, couriersDue, t('courierDues'))}
    </div>
  </div>
  ${FIN_BREAKDOWN ? `<div class="card"><h3 style="margin-top:0">${t('perShopBreakdown')}</h3><div class="table-scroll"><table><tr><th>${t('shops')}</th><th>${t('food')}</th><th>${t('blancooFees')}</th><th>${t('orders')}</th></tr>
  ${d.perShop.map(x => `<tr><td data-label="${t('shops')}">${esc(x.trade_name)}</td><td data-label="${t('food')}">${fmt(x.food)}</td><td data-label="${t('blancooFees')}">${fmt(x.fees)}</td><td data-label="${t('orders')}">${x.orders}</td></tr>`).join('')}</table></div></div>` : ''}
  ${s.totals.remaining_to_shops > 0 ? `<div class="card banner"><b>${t('remainingToShops')}: ${fmt(s.totals.remaining_to_shops)}</b><p class="muted">${t('paidToShops')}: ${fmt(s.totals.paid_to_shops)} · ${t('food')}: ${fmt(s.totals.food_owed)}</p></div>` : ''}
  <h2>${t('settlements')}</h2>
  <div class="grid c4">
    <div class="card stat"><b>${fmt(s.totals.food_owed)}</b><span>${t('food')} — ${t('shops')}</span></div>
    <div class="card stat"><b>${fmt(s.totals.paid_to_shops)}</b><span>${t('paidToShops')}</span></div>
    <div class="card stat"><b>${fmt(s.totals.remaining_to_shops)}</b><span>${t('remainingToShops')}</span></div>
    <div class="card stat"><b>${fmt(s.totals.fees_kept)} / ${fmt(s.totals.fees_total)}</b><span>${t('feesKept')}</span></div>
  </div>
  ${hasDisc ? `<div class="card"><b>${t('discrepancy')}</b>
    ${disc.missing_settlements.map(o => `<p>${t('missingSettlement')}: ${esc(o.number)}</p>`).join('')}
    ${disc.mismatched.map(o => `<p>${t('discrepancy')}: ${esc(o.number)}</p>`).join('')}</div>`
    : `<p class="muted">${t('noDiscrepancy')}</p>`}
  <div class="card" id="settlements-register"><div class="table-scroll"><table><tr><th>${t('orderNum')}</th><th>${t('shops')}</th><th class="col-opt">${t('couriers')}</th><th>${t('food')}</th><th>${t('delivery')}</th><th>${t('total')}</th><th>${t('paidToShops')}</th><th>${t('remaining')}</th><th>${t('status')}</th><th>${t('actions')}</th></tr>
  ${s.items.map(x => `<tr><td data-label="${t('orderNum')}"><a href="#" ${act('adminSettlementDetail', x.id)} data-prevent="1">${esc(x.order_number)}</a></td><td data-label="${t('shops')}">${esc(x.trade_name)}</td><td class="col-opt" data-label="${t('couriers')}">${esc(x.courier_name || '—')}</td><td data-label="${t('food')}">${fmt(x.food_amount)}</td><td data-label="${t('delivery')}">${fmt(x.delivery_amount)}</td><td data-label="${t('total')}">${fmt(x.total_amount)}</td><td data-label="${t('paidToShops')}">${fmt(x.paid_to_shop)}</td><td data-label="${t('remaining')}">${fmt(x.food_amount - x.paid_to_shop)}</td><td data-label="${t('status')}">${pill(x.status)}</td>
  <td data-label="${t('actions')}">${x.status !== 'paid' ? `<div class="row"><input id="settle-amt-${x.id}" type="number" min="1" max="${x.food_amount - x.paid_to_shop}" placeholder="${t('amount')}" style="max-width:110px"><button class="btn small" ${act('adminSettleRecord', x.id, 'pay_shop')}>${t('payShop')}</button></div>` : ''}
  ${x.kept_blancoo < x.delivery_amount ? `<div class="row" style="margin-top:4px"><input id="settle-fee-${x.id}" type="number" min="1" max="${x.delivery_amount - x.kept_blancoo}" placeholder="${t('amount')}" style="max-width:110px"><button class="btn ghost small" ${act('adminSettleRecord', x.id, 'keep_fee')}>${t('keepFee')}</button></div>` : ''}
  <div class="row" style="margin-top:4px"><input id="settle-note-${x.id}" placeholder="${t('note')}" style="max-width:180px"></div></td></tr>`).join('')}</table></div></div>`;
}
// "تأكيد الدفع" — there is no bulk-pay endpoint, so this scrolls to the
// settlements register and focuses the first unpaid row's amount input;
// the payment itself stays per-order (adminSettleRecord).
window.finConfirmPay = () => {
  const reg = $('#settlements-register');
  if (reg) reg.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const first = document.querySelector('#settlements-register input[id^="settle-amt-"]');
  if (first) first.focus();
};
window.finToggleBreakdown = () => { FIN_BREAKDOWN = !FIN_BREAKDOWN; adminFinance(); };
// FINAL EXECUTION (20 Dec 2026): record one settlement payment. The
// idempotency key is generated per click; a double click is guarded by the
// in-flight flag, and the server replays a repeated key instead of paying
// twice. 'pay_shop' = money the courier gave the shop (food price);
// 'keep_fee' = the delivery fee Blancoo kept.
const SETTLE_BUSY = new Set();
window.adminSettleRecord = async (id, kind) => {
  if (SETTLE_BUSY.has(id + kind)) return;
  const input = kind === 'pay_shop' ? $('#settle-amt-' + id) : $('#settle-fee-' + id);
  const amount = Number(input?.value);
  if (!amount || amount <= 0) return alert(t('amount'));
  const note = $('#settle-note-' + id)?.value || '';
  const key = (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'k_' + Date.now() + '_' + Math.random().toString(36).slice(2));
  SETTLE_BUSY.add(id + kind);
  try { await api(`/api/admin/settlements/${id}/record`, 'POST', { idempotency_key: key, kind, amount, note }); adminFinance(); }
  catch (e) { alert(e.message); }
  finally { SETTLE_BUSY.delete(id + kind); }
};
// FINAL EXECUTION (20 Dec 2026): one settlement + its operations log
// (every payment, with date, kind, amount, note and who recorded it).
window.adminSettlementDetail = async (id) => {
  const d = await api(`/api/admin/settlements/${id}`);
  const st = d.settlement;
  app.innerHTML = `${adminNav()}<h1>${t('settlements')} — ${esc(st.order_number)}</h1>
  <div class="card"><dl class="kv">
    <dt>${t('shops')}</dt><dd>${esc(st.trade_name)}</dd>
    <dt>${t('couriers')}</dt><dd>${esc(st.courier_name || '—')}</dd>
    <dt>${t('food')}</dt><dd>${fmt(st.food_amount)} (${t('paidToShops')}: ${fmt(st.paid_to_shop)} · ${t('remaining')}: ${fmt(st.food_amount - st.paid_to_shop)})</dd>
    <dt>${t('delivery')}</dt><dd>${fmt(st.delivery_amount)} (${t('feesKept')}: ${fmt(st.kept_blancoo)})</dd>
    <dt>${t('total')}</dt><dd><b>${fmt(st.total_amount)}</b></dd>
    <dt>${t('status')}</dt><dd>${pill(st.status)}</dd>
    <dt>${t('createdAt')}</dt><dd>${dt(st.created_at)}</dd>
    ${st.settled_at ? `<dt>${t('deliveredAt')}</dt><dd>${dt(st.settled_at)}</dd>` : ''}
  </dl></div>
  <h2>${t('settlementOps')}</h2>
  <div class="card"><div class="table-scroll"><table><tr><th>${t('at')}</th><th>${t('kind')}</th><th>${t('amount')}</th><th>${t('note')}</th></tr>
  ${d.ops.map(o => `<tr><td data-label="${t('at')}">${dt(o.at)}</td><td data-label="${t('kind')}">${esc(o.kind)}</td><td data-label="${t('amount')}">${fmt(o.amount)}</td><td data-label="${t('note')}">${esc(o.note || '')}</td></tr>`).join('') || `<tr><td colspan="4">${t('noData')}</td></tr>`}</table></div></div>
  <button class="btn ghost" ${act('go', 'finance')}>${t('back')}</button>`;
};
async function adminBackups() {
  const d = await api('/api/admin/backups');
  // REDESIGN 22 Dec 2026 (backup variant 2): daily backup cycle steps +
  // status panel. The status is derived from the real backups list
  // (non-empty = the automatic backup is working; the last backup time
  // is shown). The daily 03:14 CET automatic backup runs on the Railway
  // server; the second copy outside Railway is still NOT done (pending).
  const items = d.items || [];
  const last = items[0] || null;
  const step = (n, title, desc, state) => `<div class="step"><span class="step-n ${state}">${state === 'done' ? '✓' : state === 'pending' ? '…' : n}</span><div><b>${title}</b><p class="muted">${desc}</p></div><span style="margin-inline-start:auto">${state === 'done' ? `<span class="pill green">${t('done')}</span>` : `<span class="pill amber">${t('pending')}</span>`}</span></div>`;
  app.innerHTML = `${adminNav()}<h1>${t('backups')}</h1>
  <p class="muted">${t('backupSub')}</p>
  <div class="dash-cols">
    <div class="dash-main"><div class="panel" style="margin-top:0">
      <div class="panel-title">${t('dailyCycle')}</div>
      <div class="backup-steps">
        ${step(1, t('stepStart'), t('stepStartDesc'), 'done')}
        ${step(2, t('stepSave'), t('stepSaveDesc'), last ? 'done' : 'pending')}
        ${step(3, t('stepConfirm'), t('stepConfirmDesc'), last ? 'done' : 'pending')}
        ${step(4, t('stepSecondCopy'), t('stepSecondCopyDesc'), 'pending')}
      </div>
    </div></div>
    <div class="dash-side"><div class="panel" style="margin-top:0">
      <div class="panel-title">${t('backups')}</div>
      <p><span class="pill green">✓ ${t('backupAuto')}</span></p>
      <p class="muted">${t('backupAutoDesc')}</p>
      <p>${t('lastBackup')}: <b>${last ? dt(last.created_at) : t('noBackupYet')}</b></p>
    </div></div>
  </div>
  <p class="muted">${t('restoreWarn')}</p>
  <div class="row" style="margin-bottom:12px"><button class="btn" ${act('doBackup')}>${t('backupNow')}</button></div>
  ${items.map(b => `<div class="card"><b>${esc(b.filename)}</b> <span class="muted">${esc(b.kind)} · ${b.size} bytes · ${dt(b.created_at)}</span>
  <button class="btn ghost small" ${act('doDownload', b.id, b.filename)}>${t('download')}</button>
  <button class="btn ghost small" ${act('doRestore', b.filename)}>${t('restore')}</button></div>`).join('') || `<p class="muted">${t('noData')}</p>`}
  <div id="backup-msg"></div>`;
}
window.doBackup = async () => { await api('/api/admin/backups', 'POST'); adminBackups(); };
window.doDownload = async (id, filename) => {
  try {
    const res = await fetch(`/api/admin/backups/${encodeURIComponent(id)}/download`, { headers: { 'x-csrf-token': ME.user.csrf } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.message || d.error || ('HTTP ' + res.status)); }
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { showMsg('#backup-msg', e.message); }
};
// D9: restore needs a fresh 2FA code. Request one (emailed to the admin),
// then ask for it before sending the restore. The restore ends all
// sessions (including this one), so the page reloads to login after it.
window.doRestore = async (filename) => {
  if (!confirm(t('restoreWarn'))) return;
  try {
    const r = await api('/api/admin/backups/restore/request-code', 'POST', {});
    const code = prompt(t('restoreCodeHint'));
    if (!code) return;
    await api('/api/admin/backups/restore', 'POST', { filename, restoreTwofaId: r.restoreTwofaId, code: code.trim() });
    showMsg('#backup-msg', 'OK', true);
    setTimeout(() => location.reload(), 1500);
  } catch (e) { showMsg('#backup-msg', e.message); }
};
async function adminErrors() {
  const d = await api('/api/admin/errors');
  // REDESIGN 22 Dec 2026 (errors variant 1): the healthy state — green
  // check "no errors recorded" + the 3 watched error-type cards — when
  // the real error log is empty. When errors exist, the real rows are
  // shown instead (the type cards cannot be shown honestly then: error
  // items carry no type field, so they cannot be categorized).
  const items = d.items || [];
  app.innerHTML = `${adminNav()}<h1>${t('errors')}</h1>
  <p class="muted">${t('errorsSub')}</p>
  ${items.length === 0 ? `<div class="card healthy"><div class="healthy-check">✓</div>
  <h3>${t('noErrors')}</h3><p class="muted">${t('noErrorsDesc')}</p></div>
  <h2>${t('errorTypes')}</h2>
  <div class="grid c3">
    <div class="card"><b>${t('errTypeServer')}</b><p class="muted">${t('errTypeServerDesc')}</p></div>
    <div class="card"><b>${t('errTypeApp')}</b><p class="muted">${t('errTypeAppDesc')}</p></div>
    <div class="card"><b>${t('errTypeNetwork')}</b><p class="muted">${t('errTypeNetworkDesc')}</p></div>
  </div>`
  : `<h2>${t('recordedErrors')}</h2>
  ${items.map(e => `<div class="card audit-row"><div><b>${esc(e.message)}</b> <span class="muted">${esc(e.line)} · ${esc(e.device)}</span></div><time class="muted audit-date" dir="ltr">${dtLtr(e.at)}</time></div>`).join('')}`}`;
}
async function adminAudit() {
  const d = await api('/api/admin/audit-log');
  // REDESIGN 22 Dec 2026 (audit variant 4): the real audit-log items,
  // grouped by calendar day (newest day first), each day headed by its
  // weekday + date. No rows are hardcoded — the mockup's 9 actions are
  // examples of what the real log holds.
  const items = d.items || [];
  const groups = {};
  for (const e of items) { const k = dayTitle(e.at); (groups[k] = groups[k] || []).push(e); }
  const days = Object.keys(groups).sort((a, b) => new Date(groups[b][0].at) - new Date(groups[a][0].at));
  app.innerHTML = `${adminNav()}<h1>${t('audit')}</h1>
  <p class="muted">${t('auditSub')}</p>
  ${days.length ? days.map(day => `<div class="audit-day"><h3>${esc(dayLabel(groups[day][0].at))}</h3>
  ${groups[day].map(e => `<div class="card audit-row"><div><b>${esc(e.action)}</b> ${esc(e.target)} <span class="muted">${esc(e.details)}${e.user_name ? ' · ' + esc(e.user_name) + ' (' + esc(e.user_email || '') + ')' : ''}</span></div><time class="muted audit-date" dir="ltr">${dtLtr(e.at)}</time></div>`).join('')}</div>`).join('') : `<p class="muted">${t('noAudit')}</p>`}`;
}
// ================= ROUTER =================
window.go = (v) => { VIEW = v; render(); };
async function render() {
  // ADMIN FEATURES-1: navigating anywhere closes an open modal popup, so
  // a stale popup can never sit over the next view.
  closeModal();
  $('#foot-note').textContent = 'Blancoo — ' + t('oranOnly');
  if (!ME) {
    const ok = await loadMe();
    if (!ok) { setAdminChrome(false); return authView(); }
  }
  $('#logout-btn').style.display = '';
  $('#logout-btn').textContent = '⏻ ' + t('logout');
  $('#brand-sub').textContent = ME.user.role === 'admin' ? 'ADMINISTRATION' : ME.user.role === 'merchant' ? 'MERCHANT' : 'COURIER';
  // ADMIN REDESIGN: top-bar chrome per role. Search + bell + live line are
  // admin-only; other roles never see a control that does nothing for them.
  const isAdmin = ME.user.role === 'admin';
  setAdminChrome(isAdmin);
  $('#brand-live').style.display = isAdmin ? '' : 'none';
  $('#brand-live-text').textContent = t('liveOps');
  $('#top-search-form').style.display = isAdmin ? '' : 'none';
  // ADMIN FIXES-1: the top search placeholder is static Arabic in
  // index.html — re-apply the translated one on every render, so switching
  // the language (setLang re-renders) translates it too.
  const ts = $('#top-search');
  if (ts) ts.placeholder = t('searchPlaceholder');
  $('#bell-btn').style.display = isAdmin ? '' : 'none';
  document.body.classList.remove('login-page');
  refreshTopNav();
  updateListDrawerBtn();
  if (isAdmin) {
    // Fire-and-forget: bell count + nav pill counts from the real
    // endpoints. A failed fetch leaves the badges hidden; nothing invented.
    Promise.all([api('/api/admin/stats').catch(() => null), api('/api/admin/alerts').catch(() => null)])
      .then(([s, a]) => updateNavCounts(s, a));
  }
  const role = ME.user.role;
  try {
    if (VIEW === 'notif') return notifView();
    if (VIEW === 'support') return supportView();
    if (VIEW === 'account') return accountView();
    if (role === 'merchant') {
      if (VIEW === 'orders') return merchantOrders();
      if (VIEW === 'new') return merchantNew();
      if (VIEW === 'wallet') return merchantWallet();
      if (VIEW === 'customers') return merchantCustomers();
      return merchantHome();
    }
    if (role === 'courier') {
      if (VIEW === 'available') return courierAvailable();
      if (VIEW === 'myorders') return courierMyOrders();
      if (VIEW === 'rewards') return courierRewards();
      return courierHome();
    }
    // admin
    if (VIEW === 'orders') return adminOrders();
    if (VIEW === 'map') return adminMapCouriers();
    if (VIEW === 'shopsMap') return adminMapShops();
    if (VIEW === 'documents') return adminDocumentsList();
    if (VIEW === 'shops' || VIEW === 'couriers') return adminAccounts();
    if (VIEW === 'finance') return adminFinance();
    if (VIEW === 'rewards') return adminRewards();
    if (VIEW === 'pricing') return adminPricing();
    if (VIEW === 'backups') return adminBackups();
    if (VIEW === 'errors') return adminErrors();
    if (VIEW === 'audit') return adminAudit();
    return adminHome();
  } catch (e) {
    app.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}
// Report client errors to the server log (error monitoring, capped server-side).
window.addEventListener('error', (e) => {
  fetch('/api/log-error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: String(e.message || 'error'), line: String(e.filename || '') + ':' + (e.lineno || ''), device: navigator.userAgent.slice(0, 120) }) }).catch(() => {});
});

// ADMIN FEATURES-1: remove the rabbit's big-hop class when its animation
// ends, so the gentle infinite hop resumes (and a later tap re-triggers).
document.addEventListener('animationend', (e) => {
  if (e.target && e.target.classList && e.target.classList.contains('login-rabbit')) e.target.classList.remove('hop-big');
});

// ---- CSP-safe click dispatch (replaces inline onclick, blocked by CSP) ----
// Every button/link rendered by the views carries data-action + data-args
// (JSON). One delegated listener on document routes the click to the
// existing handler. No eval / new Function is used.
const ACTIONS = {
  go, markRead, markAllRead, ticketOpen, closeTicket, supportView,
  orderDetail, cancelOrder, courierAccept, courierDecline, courierStage,
  courierDeliver, courierCancel, adminOrderFilter, adminOrderSearch,
  adminOrderPage, adminOrderDetail, adminDecide, adminAssign,
  adminAssignPicked, adminReassignPicked, adminCancelOrder, adminOrders,
  adminAccount, adminDocuments, adminShopDocuments, adminAccounts, doBackup, doDownload,
  doRestore, adminSettleRecord, adminSettlementDetail, toggleMore,
  rabbitHop, closeModal, mapCourierPopup, mapShopFocus, mapFilter, mapCourierFull, mapCloseViewRoute,
  adminOrderScope, adminDeleteOrder, adminDocsTab, adminInviteRevoke, mapShowList, mapPoiToggle, mapZoneToggle,
  adminAcceptForCourier, adminArrivedShop, adminPickedUp, adminArrivedCustomer, adminConfirmDelivery, supportSendNew,
  adminOrderSelect, adminShopSelect, adminCourierSelect, adminDocsSelect, adminDocsRequest,
  adminMessageUser, adminViewUserOrders, mapCourierSelect, mapCourierRoute,
  finConfirmPay, finToggleBreakdown, pricesSave,
};
function handleActionClick(e) {
  const el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
  if (!el) return;
  const fn = ACTIONS[el.dataset.action];
  if (typeof fn !== 'function') return;
  if (el.dataset.prevent === '1') e.preventDefault();
  let args = [];
  if (el.dataset.args) {
    try { args = JSON.parse(el.dataset.args); } catch { return; }
    if (!Array.isArray(args)) return;
  }
  fn(...args);
}
document.addEventListener('click', handleActionClick);
render();
