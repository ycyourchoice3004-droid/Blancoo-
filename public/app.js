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
    merchant: 'محل', courier: 'مندوب', admin: 'الإدارة',
    home: 'الرئيسية', orders: 'الطلبات', newOrder: 'طلب جديد', wallet: 'المحفظة', customers: 'الزبائن',
    notifications: 'الإشعارات', support: 'الدعم', account: 'حسابي', map: 'الخريطة', shops: 'المحلات',
    couriers: 'المندوبون', finance: 'المالية', accounts: 'الحسابات', backups: 'النسخ الاحتياطي',
    errors: 'الأخطاء', audit: 'سجل التدقيق', stats: 'الأرقام', alerts: 'التنبيهات',
    todayOrders: 'طلبات اليوم', deliveredToday: 'تم تسليمها اليوم', pendingOrders: 'بانتظار المراجعة',
    pendingShops: 'محلات بانتظار القبول', pendingCouriers: 'مندوبون بانتظار القبول', onlineCouriers: 'مندوبون متصلون',
    blancooFees: 'رسوم Blancoo', total: 'المجموع', food: 'ثمن الأكل', delivery: 'التوصيل',
    customer: 'الزبون', address: 'العنوان', commune: 'البلدية', status: 'الحالة', actions: 'إجراءات',
    approve: 'قبول', reject: 'رفض', suspend: 'تعليق', activate: 'تفعيل', assign: 'تعيين',
    autoAssign: 'تعيين أقرب مندوب', save: 'حفظ', cancel: 'إلغاء', close: 'إغلاق', send: 'إرسال',
    back: 'رجوع', search: 'بحث', all: 'الكل', noData: 'لا يوجد شيء بعد',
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
    registerNumber: 'رقم السجل التجاري', specialty: 'التخصص', vehicle: 'المركبة', motorbike: 'دراجة نارية',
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
    sectionsTitle: 'أقسام الإدارة — كل قسم لوحده', openSection: 'فتح القسم', more: 'المزيد',
    mapCouriers: 'خريطة المندوبين', currentOrders: 'الطلبات الحالية', profits: 'الأرباح',
    newShops: 'طلبات محلات جديدة', quickSupport: 'دعم سريع', people: 'المندوبون والمحلات',
    loginHero: 'إدارة توصيل وهران، من مكان واحد.',
    loginHeroSub: 'الطلبات والمحلات والمندوبون والمالية — واضحة، مرتبة، وسهلة المتابعة يوماً بيوم.',
    loginFoot: 'البيانات من الخادم المشترك Blancoo Hub — وهران فقط (8 بلديات).',
    shopAmount: 'مبلغ المحل', deliveryAmount: 'مبلغ التوصيل',
    descNotif: 'تذاكر مفتوحة تحتاج انتباه الإدارة.',
    descMap: 'مواقع المندوبين من GPS حقيقي محفوظ في الخادم فقط.',
    descOrders: 'راجع الطلبات، اقبلها أو عيّن مندوباً.',
    descFinance: 'مبلغ المحل، مبلغ التوصيل، ومبلغ Blancoo.',
    descShops: 'راجع السجل التجاري قبل قبول محل جديد.',
    descSupport: 'رسائل دعم مفتوحة من المحلات والمندوبين.',
    descAccounts: 'قبول الحسابات ومتابعتها وتعليقها.',
    descRewards: 'مكافآت المندوبين: الأسبوع الأول والدعوة.',
    st_pending_admin: 'جديد', st_searching: 'جاه طلب', st_assigned: 'تم تعيين مندوب',
    st_arrived_shop: 'عند المحل', st_picked_up: 'استُلم', st_arrived_customer: 'عند الزبون',
    st_delivered: 'تم التسليم', st_rejected: 'رفضته الإدارة', st_cancelled: 'ملغى',
    st_pending: 'بانتظار القبول', st_approved: 'مقبول', st_active: 'مفعّل', st_suspended: 'معلّق',
    st_open: 'مفتوح', st_closed: 'مغلق', st_paid: 'مدفوع', st_partial: 'جزئي', st_unpaid: 'غير مدفوع',
    st_green: 'متصل', st_blue: 'في طلب', st_amber: 'GPS قديم', st_grey: 'غير متصل',
  },
  fr: {
    login: 'Connexion', email: 'E-mail', password: 'Mot de passe', name: 'Nom complet',
    phone: 'Téléphone', register: 'Créer un compte', forgot: 'Mot de passe oublié ?', logout: 'Déconnexion',
    merchant: 'Boutique', courier: 'Livreur', admin: 'Administration',
    home: 'Accueil', orders: 'Commandes', newOrder: 'Nouvelle commande', wallet: 'Portefeuille', customers: 'Clients',
    notifications: 'Notifications', support: 'Support', account: 'Mon compte', map: 'Carte', shops: 'Boutiques',
    couriers: 'Livreurs', finance: 'Finances', accounts: 'Comptes', backups: 'Sauvegardes',
    errors: 'Erreurs', audit: 'Journal', stats: 'Chiffres', alerts: 'Alertes',
    todayOrders: 'Commandes du jour', deliveredToday: 'Livrées aujourd’hui', pendingOrders: 'En attente de révision',
    pendingShops: 'Boutiques en attente', pendingCouriers: 'Livreurs en attente', onlineCouriers: 'Livreurs en ligne',
    blancooFees: 'Frais Blancoo', total: 'Total', food: 'Nourriture', delivery: 'Livraison',
    customer: 'Client', address: 'Adresse', commune: 'Commune', status: 'Statut', actions: 'Actions',
    approve: 'Accepter', reject: 'Refuser', suspend: 'Suspendre', activate: 'Activer', assign: 'Assigner',
    autoAssign: 'Assigner le plus proche', save: 'Enregistrer', cancel: 'Annuler', close: 'Fermer', send: 'Envoyer',
    back: 'Retour', search: 'Rechercher', all: 'Toutes', noData: 'Rien pour le moment',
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
    registerNumber: 'N° du registre de commerce', specialty: 'Spécialité', vehicle: 'Véhicule', motorbike: 'Moto',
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
    sectionsTitle: 'Sections de l’administration — chacune à part', openSection: 'Ouvrir la section', more: 'Plus',
    mapCouriers: 'Carte des livreurs', currentOrders: 'Commandes en cours', profits: 'Bénéfices',
    newShops: 'Nouvelles boutiques', quickSupport: 'Support rapide', people: 'Livreurs et boutiques',
    loginHero: 'Gérez les livraisons d’Oran, depuis un seul endroit.',
    loginHeroSub: 'Commandes, boutiques, livreurs et finances — clairs, rangés et faciles à suivre jour après jour.',
    loginFoot: 'Données du serveur partagé Blancoo Hub — Oran uniquement (8 communes).',
    shopAmount: 'Montant boutique', deliveryAmount: 'Montant livraison',
    descNotif: 'Tickets ouverts qui demandent l’attention de l’admin.',
    descMap: 'Positions des livreurs, GPS réel enregistré sur le serveur uniquement.',
    descOrders: 'Vérifiez les commandes, acceptez ou assignez un livreur.',
    descFinance: 'Montant boutique, montant livraison et montant Blancoo.',
    descShops: 'Vérifiez le registre de commerce avant d’accepter une boutique.',
    descSupport: 'Messages de support ouverts des boutiques et livreurs.',
    descAccounts: 'Accepter, suivre et suspendre les comptes.',
    descRewards: 'Récompenses des livreurs : première semaine et parrainage.',
    st_pending_admin: 'Nouvelle', st_searching: 'Recherche livreur', st_assigned: 'Livreur assigné',
    st_arrived_shop: 'Chez la boutique', st_picked_up: 'Récupérée', st_arrived_customer: 'Chez le client',
    st_delivered: 'Livrée', st_rejected: 'Refusée par l’admin', st_cancelled: 'Annulée',
    st_pending: 'En attente', st_approved: 'Approuvée', st_active: 'Actif', st_suspended: 'Suspendu',
    st_open: 'Ouvert', st_closed: 'Fermé', st_paid: 'Payée', st_partial: 'Partielle', st_unpaid: 'Non payée',
    st_green: 'En ligne', st_blue: 'En course', st_amber: 'GPS ancien', st_grey: 'Hors ligne',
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
function updateNavCounts(stats, alerts) {
  if (stats) {
    NAV_COUNTS.map = stats.couriersOnline;
    NAV_COUNTS.orders = stats.pendingOrders;
    NAV_COUNTS.shops = stats.shopsPending;
    NAV_COUNTS.accounts = stats.couriersPending;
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
}
function refreshTopNav() {
  if (!ME) return;
  if (ME.user.role === 'admin') adminNav();
  else if (ME.user.role === 'merchant') merchantNav();
  else courierNav();
}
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
    <div id="twofa-box"></div>`;
  $('#forgot-link').onclick = (e) => { e.preventDefault(); resetForm(); };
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
  // ADMIN-PORT (k): bulk mark-all-read + the per-item button now says what
  // it does (it was mislabelled t('close') — it marks read, it closes nothing).
  app.innerHTML = `<h1>${t('notifications')} (${d.unread})</h1>
  ${d.unread ? `<div class="row" style="margin-bottom:12px"><button class="btn" ${act('markAllRead')}>${t('markAllRead')}</button></div>` : ''}` + (d.items.length ? d.items.map(n => `
    <div class="card"><b>${esc(n.title)}</b><p>${esc(n.body)}</p><p class="muted">${dt(n.created_at)}</p>
    <button class="btn ghost small" ${act('markRead', n.id)}>${t('markRead')}</button></div>`).join('') : `<p class="muted">${t('noData')}</p>`);
}
window.markRead = async (id) => { await api(`/api/notifications/${id}/read`, 'POST'); notifView(); };
window.markAllRead = async () => { await api('/api/notifications/read-all', 'POST'); notifView(); };

async function supportView() {
  const d = await api('/api/support/tickets');
  app.innerHTML = `<h1>${t('support')}</h1>
  <div class="card"><form id="f-ticket"><label>${t('subject')}</label><input name="subject" required>
  <label>${t('message')}</label><textarea name="message" rows="3" required></textarea>
  <button class="btn" style="margin-top:10px">${t('send')}</button></form></div>
  ${d.items.map(x => `<div class="card"><b>${esc(x.subject)}</b> ${pill(x.status)} <span class="muted">${dt(x.created_at)}</span>
  <div class="row" style="margin-top:8px"><button class="btn ghost small" ${act('ticketOpen', x.id)}>${t('open')}</button></div></div>`).join('') || `<p class="muted">${t('noData')}</p>`}`;
  $('#f-ticket').onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target); await api('/api/support/tickets', 'POST', { subject: f.get('subject'), message: f.get('message'), kind: 'other' }); supportView(); };
}
window.ticketOpen = async (id) => {
  const d = await api(`/api/support/tickets/${id}/messages`);
  const canClose = d.ticket.status === 'open' && (ME.user.role === 'admin' || d.ticket.user_id === ME.user.id);
  app.innerHTML = `<h1>${esc(d.ticket.subject)}</h1>${pill(d.ticket.status)}
  <div class="card">${d.messages.map(m => `<p><b>${esc(m.sender_role)}:</b> ${esc(m.body)} <span class="muted">${dt(m.at)}</span></p>`).join('') || `<p class="muted">${t('noData')}</p>`}</div>
  <form id="f-reply"><label>${t('message')}</label><textarea name="body" rows="3" required></textarea>
  <button class="btn" style="margin-top:10px">${t('send')}</button></form>
  ${canClose ? `<button class="btn ghost" ${act('closeTicket', id)}>${t('closeTicket')}</button> ` : ''}
  <button class="btn ghost" ${act('supportView')}>${t('back')}</button>`;
  $('#f-reply').onsubmit = async (e) => { e.preventDefault(); await api(`/api/support/tickets/${id}/messages`, 'POST', { body: new FormData(e.target).get('body') }); ticketOpen(id); };
};
// ADMIN-PORT (h): close-ticket button — admin or ticket owner (the API
// enforces the same rule; previously the button did not exist at all).
window.closeTicket = async (id) => { await api(`/api/support/tickets/${id}/close`, 'POST'); supportView(); };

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
    <label>${t('commune')}</label><select name="customer_commune">${['Oran','Bir El Djir','Es Senia','Sidi Chami','Ain Turk','Karma','Gdyel','Hassi Bounif'].map(c => `<option>${c}</option>`).join('')}</select>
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
  // ADMIN REDESIGN: model pill nav in the top bar (row 2, #topnav).
  // All 14 real sections stay reachable: 8 pills in the row + 5 under
  // المزيد (rewards, pricing, backups, errors, audit). Counts come from
  // NAV_COUNTS (real /api/admin/stats + /api/admin/alerts only); a count
  // with no data yet stays hidden, never invented. Alert counts are amber.
  // The real admin has ONE map view — it stays one view, labelled as the
  // model's courier map (there is no separate shops map in the real admin).
  const pillBtn = (v, l, ck, alert) => {
    const n = ck ? (NAV_COUNTS[ck] || 0) : 0;
    return `<button class="tb-item${VIEW === v ? ' on' : ''}" ${act('go', v)}>${l}${ck ? `<span class="n${alert ? ' alert' : ''} num" data-nav-count="${ck}"${n ? '' : ' hidden'}>${n}</span>` : ''}</button>`;
  };
  const moreViews = ['rewards', 'pricing', 'backups', 'errors', 'audit'];
  const html =
    pillBtn('home', t('home')) +
    pillBtn('notif', t('alerts'), 'notif', true) +
    pillBtn('map', t('mapCouriers'), 'map', false) +
    pillBtn('orders', t('currentOrders'), 'orders', true) +
    pillBtn('finance', t('profits')) +
    pillBtn('shops', t('newShops'), 'shops', true) +
    pillBtn('support', t('quickSupport'), 'support', true) +
    pillBtn('accounts', t('accounts'), 'accounts', true) +
    `<span class="more-wrap"><button class="tb-item${moreViews.includes(VIEW) ? ' on' : ''}" ${act('toggleMore')}>${t('more')}</button>` +
    `<span class="more-pop" id="more-pop" hidden>${moreViews.map(v => `<button class="more-item${VIEW === v ? ' on' : ''}" ${act('go', v)}>${t(v)}</button>`).join('')}</span></span>`;
  const nav = $('#topnav');
  if (nav) nav.innerHTML = html;
  return '';
}
async function adminHome() {
  const d = await api('/api/admin/stats');
  const a = await api('/api/admin/alerts');
  // ADMIN REDESIGN: model dashboard — title + date, 5 KPI blocks, then
  // أقسام الإدارة with one card per section. Every number comes from the
  // two responses above; there is NO "في الطريق" or "ملغاة" KPI because
  // /api/admin/stats returns no such field, and blancooFees is the
  // all-time total (labelled رسوم Blancoo, never "مداخيل اليوم").
  const today = new Date().toLocaleDateString(LANG === 'ar' ? 'ar-DZ' : 'fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const kpi = (tile, emoji, label, value) => `<div class="card kpi"><span class="tile ${tile}">${emoji}</span><div><b class="num">${value}</b><span>${label}</span></div></div>`;
  const section = (view, tile, emoji, label, desc, count, countClass) => `<button class="section-card" ${act('go', view)}><span class="tile ${tile}">${emoji}</span><h3>${label}${count != null ? ` <span class="count-pill num ${countClass || ''}">${count}</span>` : ''}</h3><p>${desc}</p><span class="go">${t('openSection')} ←</span></button>`;
  app.innerHTML = `${adminNav()}<div class="page-head"><h1>${t('dashTitle')}</h1><p class="muted">${today}</p></div>
  <div class="kpis">
    ${kpi('red', '📦', t('todayOrders'), d.ordersToday)}
    ${kpi('green', '✓', t('deliveredToday'), d.deliveredToday)}
    ${kpi('amber', '⏳', t('pendingOrders'), d.pendingOrders)}
    ${kpi('blue', '🛵', t('onlineCouriers'), d.couriersOnline)}
    ${kpi('violet', '💰', t('blancooFees'), fmt(d.blancooFees))}
  </div>
  <h2>${t('sectionsTitle')}</h2>
  <div class="cards-grid">
    ${section('notif', 'red', '🔔', t('alerts'), t('descNotif'), a.tickets.length, 'amber')}
    ${section('map', 'green', '🗺️', t('mapCouriers'), t('descMap'), d.couriersOnline, 'neutral')}
    ${section('orders', 'blue', '📦', t('currentOrders'), t('descOrders'), d.pendingOrders, 'amber')}
    ${section('finance', 'violet', '💰', t('profits'), t('descFinance'), null)}
    ${section('shops', 'amber', '🏪', t('newShops'), t('descShops'), d.shopsPending, 'amber')}
    ${section('support', 'blue', '💬', t('quickSupport'), t('descSupport'), a.tickets.length, 'amber')}
    ${section('accounts', 'green', '👥', t('people'), t('descAccounts'), d.shopsPending + d.couriersPending, 'amber')}
    ${section('rewards', 'red', '🎁', t('rewards'), t('descRewards'), null)}
  </div>
  <h2>${t('alerts')}</h2>
  ${a.tickets.map(x => `<div class="card"><b>${esc(x.subject)}</b> ${pill(x.status)} <span class="muted">${esc(x.role)} · ${dt(x.created_at)}</span>
    <button class="btn ghost small" ${act('ticketOpen', x.id)}>${t('open')}</button></div>`).join('') || `<p class="muted">${t('noData')}</p>`}
  ${a.lowAcceptanceCouriers.map(c => `<div class="card"><b>${esc(c.name)}</b> — ${t('acceptance')}: ${c.acceptance_rate}%</div>`).join('')}`;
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
// ADMIN-PORT (b)(c): orders list state — status filter, search text and
// the real page number (the old code was hard-wired to page=1).
let ADMIN_ORDERS = { page: 1, status: '', search: '' };
const ORDER_STATUSES = ['', 'pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer', 'delivered', 'rejected', 'cancelled'];
async function adminOrders() {
  const q = new URLSearchParams({ page: ADMIN_ORDERS.page });
  if (ADMIN_ORDERS.status) q.set('status', ADMIN_ORDERS.status);
  if (ADMIN_ORDERS.search) q.set('search', ADMIN_ORDERS.search);
  const d = await api(`/api/admin/orders?${q}`);
  const pages = Math.max(1, Math.ceil((d.total || d.items.length) / 20));
  app.innerHTML = `${adminNav()}<h1>${t('orders')}</h1>
  <div class="card"><div class="row" style="flex-wrap:wrap">
    ${ORDER_STATUSES.map(s => `<button class="btn ${ADMIN_ORDERS.status === s ? '' : 'ghost'} small" ${act('adminOrderFilter', s)}>${s ? esc(s) : t('all')}</button>`).join('')}
  </div>
  <div class="row" style="margin-top:10px"><input id="admin-order-search" placeholder="${t('searchPlaceholder')}" value="${esc(ADMIN_ORDERS.search)}" style="flex:1">
  <button class="btn small" ${act('adminOrderSearch')}>${t('search')}</button></div></div>
  <div class="card"><table><tr><th>${t('orderNum')}</th><th>${t('shop')}</th><th>${t('customer')}</th><th>${t('status')}</th><th>${t('couriers')}</th><th>${t('actions')}</th></tr>
  ${d.items.map(o => `<tr><td><a href="#" ${act('adminOrderDetail', o.id)} data-prevent="1"><b>${esc(o.number)}</b></a><br><span class="muted" dir="ltr">${dtLtr(o.created_at)}</span></td>
  <td><b>${esc(o.trade_name)}</b><br><span class="muted">${esc(itemsText(o.items))}</span></td>
  <td>${esc(o.customer_name || '—')}<br><span class="muted" dir="ltr">${esc(o.customer_phone || '')}</span> · ${esc(o.customer_commune || '')}</td>
  <td>${pill(o.status)}<div class="cell-amounts"><b>${fmt(o.total_amount)}</b><span>${t('food')}: ${fmt(o.food_amount)}</span><span>${t('delivery')}: ${fmt(o.delivery_amount)}</span></div></td>
  <td>${esc(o.courier_name || '—')}${o.courier_vehicle ? `<br><span class="muted">${esc(o.courier_vehicle)}</span>` : ''}</td>
  <td>${o.status === 'pending_admin' ? `<button class="btn small" ${act('adminDecide', o.id, true)}>${t('approve')}</button> <button class="btn ghost small" ${act('adminDecide', o.id, false)}>${t('reject')}</button>` : ''}
  ${o.status === 'searching' ? `<button class="btn blue small" ${act('adminAssign', o.id)}>${t('autoAssign')}</button>` : ''}
  <button class="btn ghost small" ${act('adminOrderDetail', o.id)}>${t('open')}</button></td></tr>`).join('')}</table>
  <div class="row" style="margin-top:10px"><button class="btn ghost small" ${ADMIN_ORDERS.page <= 1 ? 'disabled' : ''} ${act('adminOrderPage', ADMIN_ORDERS.page - 1)}>${t('prevPage')}</button>
  <span class="muted">${t('page')} ${ADMIN_ORDERS.page} / ${pages} (${d.total ?? d.items.length})</span>
  <button class="btn ghost small" ${ADMIN_ORDERS.page >= pages ? 'disabled' : ''} ${act('adminOrderPage', ADMIN_ORDERS.page + 1)}>${t('nextPage')}</button></div></div>`;
  // ADMIN FIXES-2: the in-page search input is re-rendered by adminOrders()
  // on every search, so wire Enter here (not once at load - the element is
  // recreated each render). Enter runs the same search as the button,
  // exactly once (direct call; no form around it, so no implicit
  // submission to stop).
  const aos = $('#admin-order-search');
  if (aos) aos.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); window.adminOrderSearch(); } });
}
window.adminOrderFilter = (s) => { ADMIN_ORDERS.status = s; ADMIN_ORDERS.page = 1; adminOrders(); };
window.adminOrderSearch = () => { ADMIN_ORDERS.search = $('#admin-order-search').value.trim(); ADMIN_ORDERS.page = 1; adminOrders(); };
window.adminOrderPage = (p) => { ADMIN_ORDERS.page = Math.max(1, p); adminOrders(); };
// ADMIN-PORT (a): order-detail view — full order, timeline, amounts,
// courier, customer, and the reject/cancel reason when there is one.
window.adminOrderDetail = async (id) => {
  const d = await api(`/api/admin/orders/${id}`);
  const o = d.order;
  const active = ['pending_admin', 'searching', 'assigned', 'arrived_shop', 'picked_up', 'arrived_customer'].includes(o.status);
  app.innerHTML = `${adminNav()}<h1>${esc(o.number)} ${pill(o.status)}</h1>
  <div class="card"><dl class="kv">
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
  ${active ? `<button class="btn ghost" ${act('adminCancelOrder', o.id)}>${t('adminCancel')}</button>` : ''}
  <button class="btn ghost" ${act('adminOrders')}>${t('back')}</button>
  </div></div>`;
  const sel = $('#pick-courier');
  if (sel) {
    try {
      const c = await api(`/api/admin/couriers/online?orderId=${o.id}`);
      sel.innerHTML = `<option value="">${t('pickCourier')}</option>` + c.items.map(x => `<option value="${x.id}">${esc(x.name)} — ${esc(x.vehicle)}${x.distance_km != null ? ` · ${x.distance_km} ${t('km')}` : ''} · ${esc(x.phone)}</option>`).join('');
      if (!c.items.length) sel.innerHTML = `<option value="">${t('noCourier')}</option>`;
    } catch { sel.innerHTML = `<option value="">${t('noCourier')}</option>`; }
  }
};
window.adminDecide = async (id, ok) => {
  // ADMIN-PORT (d): reject asks for the reason the shop will be told.
  let reason = '';
  if (!ok) { reason = prompt(t('rejectPrompt'), '') || ''; }
  await api(`/api/admin/orders/${id}/decide`, 'POST', { approve: ok, reason });
  if ($('#pick-courier')) adminOrderDetail(id); else adminOrders();
};
window.adminAssign = async (id) => { try { const d = await api(`/api/admin/orders/${id}/assign`, 'POST', {}); alert(d.courier || 'OK'); adminOrderDetail(id); } catch (e) { alert(e.message); } };
window.adminAssignPicked = async (id) => {
  const cid = $('#pick-courier')?.value;
  if (!cid) return alert(t('pickCourier'));
  try { const d = await api(`/api/admin/orders/${id}/assign`, 'POST', { courierId: cid }); alert(d.courier || 'OK'); adminOrderDetail(id); } catch (e) { alert(e.message); }
};
window.adminReassignPicked = async (id) => {
  const cid = $('#pick-courier')?.value;
  if (!cid) return alert(t('pickCourier'));
  try { const d = await api(`/api/admin/orders/${id}/reassign`, 'POST', { courierId: cid }); alert(d.courier || 'OK'); adminOrderDetail(id); } catch (e) { alert(e.message); }
};
window.adminCancelOrder = async (id) => {
  const reason = prompt(t('cancelReasonPrompt'), '');
  if (reason === null) return;
  if (!confirm(t('confirmCancelOrder'))) return;
  try { await api(`/api/admin/orders/${id}/cancel`, 'POST', { reason }); adminOrderDetail(id); } catch (e) { alert(e.message); }
};
async function adminMap() {
  const d = await api('/api/admin/map');
  // ADMIN REDESIGN: model map — full-bleed, legend in the UI language.
  // Pin colours are the SERVER's (src/api.js /api/admin/map): green =
  // online with fresh GPS, blue = on an order, amber = online but GPS
  // older than 10 min, grey = offline. Shop pins stay one style: the
  // endpoint returns no open/closed state, so no open/closed colour is
  // invented. Real GPS only — positions come from the response.
  app.innerHTML = `${adminNav()}<h1>${t('mapCouriers')} — Oran</h1>
  <p class="muted map-legend"><span><span class="dot" style="background:#0e9f6e"></span>${t('st_green')}</span><span><span class="dot" style="background:#2563eb"></span>${t('st_blue')}</span><span><span class="dot" style="background:#d97706"></span>${t('st_amber')}</span><span><span class="dot" style="background:#9ca3af"></span>${t('st_grey')}</span><span>🏪 ${t('shops')}</span></p>
  <div id="admin-map" class="map map-full"></div><div id="map-detail" style="margin-top:12px"></div>`;
  const m = initMap('admin-map');
  if (m) {
    for (const s of d.shops) L.marker([s.lat, s.lng], { icon: L.divIcon({ html: '🏪', className: '', iconSize: [24, 24] }) }).addTo(m).bindPopup(`<b>${esc(s.trade_name)}</b><br>${esc(s.commune)}`);
    for (const c of d.couriers) {
      if (!c.lat) continue;
      const color = { green: '#0e9f6e', blue: '#2563eb', amber: '#d97706', grey: '#9ca3af' }[c.color];
      const mk = L.circleMarker([c.lat, c.lng], { color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.95, radius: 9 }).addTo(m);
      mk.bindPopup(`<b>${esc(c.name)}</b><br>${esc(c.phone)}<br>${c.color} · GPS ${c.gps_age_sec ?? '—'}s`);
      mk.on('click', () => {
        $('#map-detail').innerHTML = `<div class="card"><h3>${esc(c.name)} ${pill(c.color)}</h3>
        <dl class="kv"><dt>${t('phone')}</dt><dd><a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></dd>
        <dt>GPS</dt><dd>${c.lat}, ${c.lng}</dd><dt>${t('gpsAge')}</dt><dd>${c.gps_age_sec ?? '—'} s</dd>
        <dt>${t('currentOrder')}</dt><dd>${c.current_order ? esc(c.current_order.number) + ' — ' + esc(c.current_order.status) : '—'}</dd></dl></div>`;
      });
    }
  }
}
async function adminAccounts() {
  const role = VIEW === 'shops' ? 'merchant' : VIEW === 'couriers' ? 'courier' : null;
  const d = await api(`/api/admin/accounts?role=${role || ''}`);
  const title = role === 'merchant' ? t('shops') : role === 'courier' ? t('couriers') : t('accounts');
  // ADMIN REDESIGN: role filter lives here now — the top nav keeps one
  // الحسابات pill, and الكل / المحلات / المندوبون switch the same list.
  app.innerHTML = `${adminNav()}<h1>${title}</h1>
  <div class="tabs">
    <button class="${!role ? 'on' : ''}" ${act('go', 'accounts')}>${t('all')}</button>
    <button class="${role === 'merchant' ? 'on' : ''}" ${act('go', 'shops')}>${t('shops')}</button>
    <button class="${role === 'courier' ? 'on' : ''}" ${act('go', 'couriers')}>${t('couriers')}</button>
  </div>
  ${d.items.map(u => `<div class="card"><div class="row"><b>${esc(u.name)}</b> ${pill(u.status)}<span class="muted">${u.email_verified_at ? '✓ ' + t('emailVerified') : '✗ ' + t('emailNotVerified')}</span><span class="grow"></span><span class="muted">${esc(u.email)} · ${esc(u.phone)}</span></div>
  <p class="muted">${esc(u.trade_name || u.vehicle || u.role || '')} ${esc(u.commune || '')} ${u.acceptance_rate != null ? '· ' + t('acceptance') + ': ' + u.acceptance_rate + '%' : ''}</p>
  <div class="row">
    ${u.status !== 'active' ? `<button class="btn small" ${act('adminAccount', u.id, 'approve')}>${t('approve')}</button>` : ''}
    ${u.status !== 'rejected' ? `<button class="btn ghost small" ${act('adminAccount', u.id, 'reject')}>${t('reject')}</button>` : ''}
    ${u.status !== 'suspended' ? `<button class="btn ghost small" ${act('adminAccount', u.id, 'suspend')}>${t('suspend')}</button>` : ''}
    ${u.status === 'suspended' ? `<button class="btn small" ${act('adminAccount', u.id, 'activate')}>${t('activate')}</button>` : ''}
    ${role === 'courier' ? `<button class="btn ghost small" ${act('adminDocuments', u.id)}>${t('viewDocs')}</button>` : ''}
  </div></div>`).join('') || `<p class="muted">${t('noData')}</p>`}`;
}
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
// ADMIN-PORT (i): rewards view, read-only — per-courier totals + every row.
async function adminRewards() {
  const d = await api('/api/admin/rewards');
  app.innerHTML = `${adminNav()}<h1>${t('rewards')}</h1>
  <div class="grid c3"><div class="card stat"><b>${fmt(d.grand_total)}</b><span>${t('totalRewards')}</span></div>
  <div class="card stat"><b>${d.perCourier.length}</b><span>${t('couriers')}</span></div>
  <div class="card stat"><b>${d.total}</b><span>${t('rewards')}</span></div></div>
  <div class="card"><table><tr><th>${t('couriers')}</th><th>${t('referralRewards')}</th><th>${t('firstWeekReward')}</th><th>${t('total')}</th></tr>
  ${d.perCourier.map(c => `<tr><td>${esc(c.courier_name)} · ${esc(c.courier_phone)}</td><td>${fmt(c.referral_amount)} (${c.referral_count})</td><td>${c.first_week_orders}/10 — ${c.first_week_reward ? fmt(c.first_week_reward) : '—'}</td><td>${fmt(c.total_amount)}</td></tr>`).join('')}</table></div>
  <div class="card"><table><tr><th>${t('couriers')}</th><th>${t('kind')}</th><th>${t('amount')}</th><th>${t('at')}</th></tr>
  ${d.items.map(r => `<tr><td>${esc(r.courier_name)}</td><td>${esc(r.kind)}</td><td>${fmt(r.amount)}</td><td>${dt(r.at)}</td></tr>`).join('')}</table></div>`;
}
// ADMIN-PORT (j): pricing, READ-ONLY display — the price is a hardcoded
// constant (55 DZD/km, min 250 DZD) and cannot be changed from this screen.
async function adminPricing() {
  const d = await api('/api/admin/pricing');
  app.innerHTML = `${adminNav()}<h1>${t('pricing')}</h1>
  <div class="card"><dl class="kv">
    <dt>${t('delivery')}</dt><dd><b>${d.per_km} ${t('perKm')}</b></dd>
    <dt>${t('minDelivery')}</dt><dd><b>${fmt(d.min_delivery)}</b></dd>
    <dt>Formula</dt><dd>max(${fmt(d.min_delivery)}, round(km × ${d.per_km}))</dd>
  </dl><p class="muted">${t('readOnly')}</p></div>`;
}
async function adminFinance() {
  const d = await api('/api/admin/finance');
  const s = await api('/api/admin/settlements');
  const disc = s.discrepancies;
  const hasDisc = disc.missing_settlements.length || disc.mismatched.length;
  // ADMIN REDESIGN: model finance — 3 profit boxes + payout banner +
  // per-shop rows. All three boxes are server-computed totals: shop money
  // is SUM(food_amount), delivery money is SUM(delivery_amount) (that fee
  // is what Blancoo keeps), and the Blancoo box is the settled kept-fees
  // total from the ledger (kept / total). The delivered-orders count moves
  // to the subtitle line.
  app.innerHTML = `${adminNav()}<div class="page-head"><h1>${t('finance')}</h1><p class="muted">${t('deliveredCount')}: ${d.totals.n}</p></div>
  <div class="kpis" style="grid-template-columns:repeat(3,1fr)">
    <div class="card kpi"><span class="tile red">🏪</span><div><b class="num">${fmt(d.totals.food)}</b><span>${t('shopAmount')}</span></div></div>
    <div class="card kpi"><span class="tile blue">🛵</span><div><b class="num">${fmt(d.totals.fees)}</b><span>${t('deliveryAmount')}</span></div></div>
    <div class="card kpi"><span class="tile violet">💰</span><div><b class="num">${fmt(s.totals.fees_kept)} / ${fmt(s.totals.fees_total)}</b><span>${t('feesKept')}</span></div></div>
  </div>
  ${s.totals.remaining_to_shops > 0 ? `<div class="card banner"><b>${t('remainingToShops')}: ${fmt(s.totals.remaining_to_shops)}</b><p class="muted">${t('paidToShops')}: ${fmt(s.totals.paid_to_shops)} · ${t('food')}: ${fmt(s.totals.food_owed)}</p></div>` : ''}
  <div class="card"><table><tr><th>${t('shops')}</th><th>${t('food')}</th><th>${t('blancooFees')}</th><th>${t('orders')}</th></tr>
  ${d.perShop.map(s => `<tr><td>${esc(s.trade_name)}</td><td>${fmt(s.food)}</td><td>${fmt(s.fees)}</td><td>${s.orders}</td></tr>`).join('')}</table></div>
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
  <div class="card"><table><tr><th>${t('orderNum')}</th><th>${t('shops')}</th><th>${t('couriers')}</th><th>${t('food')}</th><th>${t('delivery')}</th><th>${t('total')}</th><th>${t('paidToShops')}</th><th>${t('remaining')}</th><th>${t('status')}</th><th>${t('actions')}</th></tr>
  ${s.items.map(x => `<tr><td><a href="#" ${act('adminSettlementDetail', x.id)} data-prevent="1">${esc(x.order_number)}</a></td><td>${esc(x.trade_name)}</td><td>${esc(x.courier_name || '—')}</td><td>${fmt(x.food_amount)}</td><td>${fmt(x.delivery_amount)}</td><td>${fmt(x.total_amount)}</td><td>${fmt(x.paid_to_shop)}</td><td>${fmt(x.food_amount - x.paid_to_shop)}</td><td>${pill(x.status)}</td>
  <td>${x.status !== 'paid' ? `<div class="row"><input id="settle-amt-${x.id}" type="number" min="1" max="${x.food_amount - x.paid_to_shop}" placeholder="${t('amount')}" style="max-width:110px"><button class="btn small" ${act('adminSettleRecord', x.id, 'pay_shop')}>${t('payShop')}</button></div>` : ''}
  ${x.kept_blancoo < x.delivery_amount ? `<div class="row" style="margin-top:4px"><input id="settle-fee-${x.id}" type="number" min="1" max="${x.delivery_amount - x.kept_blancoo}" placeholder="${t('amount')}" style="max-width:110px"><button class="btn ghost small" ${act('adminSettleRecord', x.id, 'keep_fee')}>${t('keepFee')}</button></div>` : ''}
  <div class="row" style="margin-top:4px"><input id="settle-note-${x.id}" placeholder="${t('note')}" style="max-width:180px"></div></td></tr>`).join('')}</table></div>`;
}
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
  <div class="card"><table><tr><th>${t('at')}</th><th>${t('kind')}</th><th>${t('amount')}</th><th>${t('note')}</th></tr>
  ${d.ops.map(o => `<tr><td>${dt(o.at)}</td><td>${esc(o.kind)}</td><td>${fmt(o.amount)}</td><td>${esc(o.note || '')}</td></tr>`).join('') || `<tr><td colspan="4">${t('noData')}</td></tr>`}</table></div>
  <button class="btn ghost" ${act('go', 'finance')}>${t('back')}</button>`;
};
async function adminBackups() {
  const d = await api('/api/admin/backups');
  app.innerHTML = `${adminNav()}<h1>${t('backups')}</h1>
  <p class="muted">${t('restoreWarn')}</p>
  <div class="row" style="margin-bottom:12px"><button class="btn" ${act('doBackup')}>${t('backupNow')}</button></div>
  ${d.items.map(b => `<div class="card"><b>${esc(b.filename)}</b> <span class="muted">${esc(b.kind)} · ${b.size} bytes · ${dt(b.created_at)}</span>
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
  app.innerHTML = `${adminNav()}<h1>${t('errors')}</h1>
  ${d.items.map(e => `<div class="card audit-row"><div><b>${esc(e.message)}</b> <span class="muted">${esc(e.line)} · ${esc(e.device)}</span></div><time class="muted audit-date" dir="ltr">${dtLtr(e.at)}</time></div>`).join('') || `<p class="muted">${t('noData')}</p>`}`;
}
async function adminAudit() {
  const d = await api('/api/admin/audit-log');
  app.innerHTML = `${adminNav()}<h1>${t('audit')}</h1>
  ${d.items.map(e => `<div class="card audit-row"><div><b>${esc(e.action)}</b> ${esc(e.target)} <span class="muted">${esc(e.details)}${e.user_name ? ' · ' + esc(e.user_name) + ' (' + esc(e.user_email || '') + ')' : ''}</span></div><time class="muted audit-date" dir="ltr">${dtLtr(e.at)}</time></div>`).join('') || `<p class="muted">${t('noData')}</p>`}`;
}

// ================= ROUTER =================
window.go = (v) => { VIEW = v; render(); };
async function render() {
  $('#foot-note').textContent = 'Blancoo — ' + t('oranOnly');
  if (!ME) {
    const ok = await loadMe();
    if (!ok) return authView();
  }
  $('#logout-btn').style.display = '';
  $('#logout-btn').textContent = '⏻ ' + t('logout');
  $('#brand-sub').textContent = ME.user.role === 'admin' ? 'ADMINISTRATION' : ME.user.role === 'merchant' ? 'MERCHANT' : 'COURIER';
  // ADMIN REDESIGN: top-bar chrome per role. Search + bell + live line are
  // admin-only; other roles never see a control that does nothing for them.
  const isAdmin = ME.user.role === 'admin';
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
    if (VIEW === 'map') return adminMap();
    if (VIEW === 'shops' || VIEW === 'couriers' || VIEW === 'accounts') return adminAccounts();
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
  adminAccount, adminDocuments, adminAccounts, doBackup, doDownload,
  doRestore, adminSettleRecord, adminSettlementDetail, toggleMore,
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
