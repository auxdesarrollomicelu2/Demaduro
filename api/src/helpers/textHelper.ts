/**
 * Texto en minúsculas, sin tildes ni espacios sobrantes, para comparar nombres
 */
export const normalizeText = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
