import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react'

export type AppLanguage = 'es' | 'en'

interface I18nContextValue {
  lang: AppLanguage
  isEn: boolean
  t(es: string, en: string): string
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'es',
  isEn: false,
  t: (es) => es,
})

export function I18nProvider({
  language,
  children,
}: {
  language: AppLanguage
  children: ReactNode
}) {
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language
    }
  }, [language])

  const t = useCallback(
    (es: string, en: string) => (language === 'en' ? en : es),
    [language],
  )

  const value = useMemo<I18nContextValue>(
    () => ({
      lang: language,
      isEn: language === 'en',
      t,
    }),
    [language, t],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
