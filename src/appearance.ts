export const FONT_SIZE_KEY = 'jobProgressFontSize'
export const DEFAULT_FONT_SIZE = '14'

export const fontSizeOptions = [
  { value: '12', label: '12 px' },
  { value: '14', label: '14 px' }
] as const

export const isCompactFont = (value: unknown) => value === '12'
