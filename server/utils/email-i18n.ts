export const LOCALIZED_SUBJECTS: Record<string, Record<string, string>> = {
  Welcome: {
    en: 'Welcome to Coach Row!',
    hu: 'Üdvözlünk a Coach Row platformon!',
    de: 'Willkommen bei Coach Row!',
    es: '¡Bienvenido a Coach Row!',
    fr: 'Bienvenue sur Coach Row !'
  },
  WorkoutReceived: {
    en: 'Great shift: your workout is in the books',
    hu: 'Jó edzés: rögzítettük a legutóbbi edzésedet',
    de: 'Gute Leistung: Dein Training wurde erfasst',
    es: 'Gran trabajo: tu entrenamiento ha sido registrado',
    fr: 'Bravo : votre séance van bien été enregistrée'
  },
  WorkoutAnalysisReady: {
    en: 'Excellent work: your workout analysis is ready',
    hu: 'Kiváló munka: elkészült az edzésed elemzése',
    de: 'Hervorragend: Deine Trainingsanalyse ist fertig',
    es: 'Excelente trabajo: tu análisis de entrenamiento está listo',
    fr: 'Excellent travail : votre analyse de séance est prête'
  },
  ThresholdUpdateDetected: {
    en: 'Level Up! New Threshold Detected',
    hu: 'Szintlépés! Új küszöbértéket detektáltunk',
    de: 'Level Up! Neuer Schwellenwert erkannt',
    es: '¡Nivel arriba! Nuevo umbral detectado',
    fr: 'Niveau supérieur ! Nouveau seuil détecté'
  },
  DailyRecommendation: {
    en: "Today's Training",
    hu: 'Mai edzésajánlás',
    de: 'Heutiges Training',
    es: 'Entrenamiento de hoy',
    fr: 'Entraînement du jour'
  },
  SubscriptionStarted: {
    en: 'Welcome to Coach Row Pro!',
    hu: 'Üdvözlünk a Coach Row Pro-ban!',
    de: 'Willkommen bei Coach Row Pro!',
    es: '¡Bienvenido a Coach Row Pro!',
    fr: 'Bienvenue sur Coach Row Pro !'
  },
  AccountDeletionScheduled: {
    en: 'Your Coach Row account deletion has been scheduled',
    hu: 'Fiókod törlése ütemezve lett a Coach Row rendszerében',
    de: 'Löschung Deines Coach Row Kontos wurde geplant',
    es: 'Se ha programado la eliminación de tu cuenta en Coach Row',
    fr: 'La suppression de votre compte Coach Row a été programmée'
  },
  TrialEndingSoon: {
    en: 'Your Coach Row performance trial ends soon',
    hu: 'Hamarosan véget ér a Coach Row próbaidőszakod',
    de: 'Dein Coach Row Testzeitraum endet bald',
    es: 'Tu prueba de rendimiento en Coach Row termina pronto',
    fr: "Votre période d'essai Coach Row se termine bientôt"
  },
  PaymentFailed: {
    en: 'Action Required: Payment failed for your Coach Row subscription',
    hu: 'Intézkedés szükséges: Sikertelen fizetés a Coach Row előfizetésednél',
    de: 'Handlungsbedarf: Zahlung für Dein Coach Row Abonnement fehlgeschlagen',
    es: 'Acción requerida: Pago fallido para tu suscripción de Coach Row',
    fr: 'Action requise : Échec du paiement de votre abonnement Coach Row'
  },
  PaymentSucceeded: {
    en: 'Receipt for your Coach Row subscription payment',
    hu: 'Bizonylat a Coach Row előfizetési fizetésedről',
    de: 'Quittung für Deine Coach Row Abonnementzahlung',
    es: 'Recibo de tu pago de suscripción a Coach Row',
    fr: 'Reçu de paiement pour votre abonnement Coach Row'
  },
  SubscriptionCanceled: {
    en: 'Your Coach Row subscription has been canceled',
    hu: 'Coach Row előfizetésed törölve lett',
    de: 'Dein Coach Row Abonnement wurde gekündigt',
    es: 'Tu suscripción a Coach Row ha sido cancelada',
    fr: 'Votre abonnement Coach Row a été annulé'
  },
  CoachInvite: {
    en: 'You have been invited to Coach Row',
    hu: 'Meghívást kaptál a Coach Row platformra',
    de: 'Du wurdest zu Coach Row eingeladen',
    es: 'Has sido invitado a Coach Row',
    fr: 'Vous avez été invité sur Coach Row'
  },
  TeamInvite: {
    en: 'You have been invited to join a team on Coach Row',
    hu: 'Meghívást kaptál egy csapathoz a Coach Row rendszerében',
    de: 'Du wurdest eingeladen, einem Team auf Coach Row beizutreten',
    es: 'Has sido invitado a unirte a un equipo en Coach Row',
    fr: 'Vous avez été invité à rejoindre une équipe sur Coach Row'
  },
  OnboardingDripDay2: {
    en: 'Connect your training apps to unlock Coach Row',
    hu: 'Csatlakoztasd az edzésalkalmazásaidat a Coach Row használatához',
    de: 'Verbinde Deine Trainings-Apps, um Coach Row freizuschalten',
    es: 'Conecta tus aplicaciones de entrenamiento para desbloquear Coach Row',
    fr: "Connectez vos applications d'entraînement pour débloquer Coach Row"
  },
  OnboardingDripDay7: {
    en: 'How was your first week with Coach Row?',
    hu: 'Hogy telt az első heted a Coach Row-szal?',
    de: 'Wie war Deine erste Woche bei Coach Row?',
    es: '¿Cómo fue tu primera semana con Coach Row?',
    fr: "Comment s'est passée votre première semaine avec Coach Row ?"
  },
  MarketingBroadcast: {
    en: 'Coach Row Update',
    hu: 'Coach Row frissítés',
    de: 'Coach Row Update',
    es: 'Actualización de Coach Row',
    fr: 'Mise à jour Coach Row'
  }
}

export function resolveEmailSubject(
  templateKey: string,
  lang?: string | null,
  fallbackSubject?: string
): string {
  const normLang = (lang || 'en').toLowerCase().slice(0, 2)
  const templateSubjects = LOCALIZED_SUBJECTS[templateKey]

  if (templateSubjects && templateSubjects[normLang]) {
    return templateSubjects[normLang]
  }

  if (templateSubjects && templateSubjects.en) {
    return templateSubjects.en
  }

  return fallbackSubject || 'Coach Row'
}
