import { Tolgee, DevTools, LanguageDetector, LanguageStorage } from '@tolgee/web'
import { FormatIcu } from '@tolgee/format-icu'
import { VueTolgee } from '@tolgee/vue'
import type { TreeTranslationsData } from '@tolgee/web'

import {
  AI_LANGUAGE_TO_UI_LOCALE,
  detectBrowserUiLocale,
  isDefaultLanguagePreference,
  LOCALE_COOKIE_NAME,
  normalizeUiLocale,
  parseAcceptLanguageHeader,
  type UiLocale
} from '#shared/ui-locale'

type StaticRecord = TreeTranslationsData | (() => Promise<TreeTranslationsData>)

// `en` (the fallback) ships with the plugin; every other locale is a lazy chunk
// per namespace, loaded on demand by Tolgee (or awaited below for the initial locale).
const enModules = import.meta.glob<TreeTranslationsData>('../i18n/en/*.json', {
  eager: true,
  import: 'default'
})
const otherModules = import.meta.glob<TreeTranslationsData>(
  ['../i18n/*/*.json', '!../i18n/en/*.json'],
  { import: 'default' }
)
// '../i18n/de/common.json' -> 'de:common'
const toRecordKey = (path: string) => path.replace(/^.*\/i18n\/([^/]+)\/([^/]+)\.json$/, '$1:$2')
const STATIC_DATA: Record<string, StaticRecord> = Object.fromEntries(
  [...Object.entries(enModules), ...Object.entries(otherModules)].map(([path, data]) => [
    toRecordKey(path),
    data
  ])
)

const LANGUAGE_MAP: Record<string, string> = {
  ...AI_LANGUAGE_TO_UI_LOCALE,
  Portuguese: 'pt',
  Danish: 'da',
  Norwegian: 'no',
  Swedish: 'sv',
  Finnish: 'fi',
  Polish: 'pl',
  Turkish: 'tr',
  Romanian: 'ro',
  Slovak: 'sk',
  Czech: 'cs',
  Greek: 'el',
  Bulgarian: 'bg',
  Croatian: 'hr',
  Slovenian: 'sl',
  Estonian: 'et',
  Latvian: 'lv',
  Lithuanian: 'lt',
  Korean: 'ko'
}

export default defineNuxtPlugin(async (nuxtApp) => {
  const config = useRuntimeConfig()
  const { apiUrl, apiKey } = config.public.tolgee
  const canUseDevTools = import.meta.client && import.meta.dev && Boolean(apiUrl) && Boolean(apiKey)

  const builder = Tolgee().use(FormatIcu())

  // LanguageDetector and LanguageStorage use localStorage/navigator — browser only.
  // DevTools also requires a browser context + valid API credentials.
  if (import.meta.client) {
    builder.use(LanguageDetector()).use(LanguageStorage())

    if (canUseDevTools) {
      builder.use(DevTools())
    }
  }

  // Determine initial language:
  // ?lang= > cookie > explicit user preference > browser > default session/en
  const localeCookie = useCookie(LOCALE_COOKIE_NAME, { maxAge: 60 * 60 * 24 * 365 })
  const { data: session } = useAuth()
  const route = useRoute()
  const langFromQuery = normalizeUiLocale(route.query.lang)
  const sessionUser = session.value?.user as
    { uiLanguage?: string | null; language?: string | null } | undefined
  const sessionUiLang = normalizeUiLocale(sessionUser?.uiLanguage)
  const mappedSessionLanguage = sessionUser?.language
    ? LANGUAGE_MAP[sessionUser.language]
    : undefined
  const sessionHasExplicitLanguage =
    !!sessionUser && !isDefaultLanguagePreference(sessionUser.uiLanguage, sessionUser.language)
  const detectedLocale = useState<UiLocale | null>('tolgee-detected-ui-locale', () => {
    if (import.meta.server) {
      return parseAcceptLanguageHeader(useRequestHeader('accept-language'))
    }

    return detectBrowserUiLocale(
      navigator.languages?.length ? navigator.languages : navigator.language
    )
  })

  let initialLanguage = 'en'

  if (langFromQuery) {
    initialLanguage = langFromQuery
    localeCookie.value = langFromQuery
  } else if (normalizeUiLocale(localeCookie.value)) {
    initialLanguage = localeCookie.value as string
  } else if (sessionHasExplicitLanguage && sessionUiLang) {
    initialLanguage = sessionUiLang
  } else if (sessionHasExplicitLanguage && mappedSessionLanguage) {
    initialLanguage = mappedSessionLanguage
  } else if (detectedLocale.value) {
    initialLanguage = detectedLocale.value
    localeCookie.value = detectedLocale.value
  } else if (sessionUiLang) {
    initialLanguage = sessionUiLang
  }

  // Resolve the initial locale's namespaces up front so SSR and hydration render
  // translated text instead of keys/English while the lazy chunks load.
  const staticData = { ...STATIC_DATA }
  await Promise.all(
    Object.entries(staticData)
      .filter(
        ([key, value]) => key.startsWith(`${initialLanguage}:`) && typeof value === 'function'
      )
      .map(async ([key, load]) => {
        staticData[key] = await (load as () => Promise<TreeTranslationsData>)()
      })
  )

  const tolgee = builder.init({
    language: initialLanguage,
    // English is the source of truth: any key missing from the active locale's
    // static data resolves against `en` instead of rendering the raw key.
    // Without this, a Hungarian visitor sees the literal identifier
    // (`upload_title`) wherever a translation has not landed yet.
    // See docs/04-guides/localization.md, "Missing Translations and the
    // English Fallback" (CW-524).
    fallbackLanguage: 'en',
    staticData,
    ...(canUseDevTools ? { apiUrl, apiKey } : {})
  })

  if (import.meta.client) {
    nuxtApp.hook('app:mounted', () => {
      void tolgee.run().then(() => {
        // Re-apply after run() in case LanguageStorage restored a previous locale
        if (langFromQuery && tolgee.getLanguage() !== langFromQuery) {
          void tolgee.changeLanguage(langFromQuery)
        }

        // Keep the cookie aligned with Tolgee when the user has not chosen explicitly yet.
        const resolvedLocale = normalizeUiLocale(tolgee.getLanguage())
        if (
          resolvedLocale &&
          localeCookie.value !== resolvedLocale &&
          !sessionHasExplicitLanguage
        ) {
          localeCookie.value = resolvedLocale
        }

        // Strip ?lang= so the URL stays clean after the preference is stored
        if (langFromQuery && route.query.lang != null) {
          const query = { ...route.query }
          delete query.lang
          void navigateTo({ path: route.path, query, hash: route.hash }, { replace: true })
        }
      })

      // Watch for user language preference changes
      const userStore = useUserStore()
      // Skip the first sync when ?lang= already chose the locale for this visit
      let skipUserLangSync = Boolean(langFromQuery)

      watch(
        [
          () => userStore.user?.uiLanguage,
          () => userStore.profile?.uiLanguage,
          () => userStore.user?.language,
          () => userStore.profile?.language
        ],
        ([userUiLang, profileUiLang, userLang, profileLang]) => {
          if (skipUserLangSync) {
            skipUserLangSync = false
            return
          }

          const resolvedUiLang = profileUiLang || userUiLang
          const resolvedAiLang = profileLang || userLang

          // Keep a detected browser/cookie locale until the profile stores a real preference.
          if (isDefaultLanguagePreference(resolvedUiLang, resolvedAiLang)) {
            const activeLocale =
              normalizeUiLocale(tolgee.getLanguage()) ?? normalizeUiLocale(localeCookie.value)
            if (activeLocale && activeLocale !== 'en') {
              return
            }
          }

          let newIsoCode: string | null = normalizeUiLocale(resolvedUiLang)
          if (!newIsoCode) {
            if (resolvedAiLang) {
              newIsoCode = LANGUAGE_MAP[resolvedAiLang] ?? null
            }
          }

          if (newIsoCode) {
            // Update Cookie for SSR
            if (localeCookie.value !== newIsoCode) {
              localeCookie.value = newIsoCode
            }
            // Update Tolgee Instance
            if (tolgee.getLanguage() !== newIsoCode) {
              void tolgee.changeLanguage(newIsoCode)
            }
          }
        },
        { immediate: true }
      )
    })
  }

  nuxtApp.vueApp.use(VueTolgee, { tolgee, enableSSR: true })

  return {
    provide: {
      tolgee
    }
  }
})
