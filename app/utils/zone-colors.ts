// Standard zone colors for consistency across the application
export const ZONE_COLORS = [
  'rgb(16, 185, 129)', // Z1 - Emerald Green (Recovery)
  'rgb(59, 130, 246)', // Z2 - Royal Blue (Endurance)
  'rgb(245, 158, 11)', // Z3 - Amber/Gold (Tempo)
  'rgb(249, 115, 22)', // Z4 - Deep Orange (Threshold)
  'rgb(239, 68, 68)', // Z5 - Bright Red (VO2 Max)
  'rgb(168, 85, 247)', // Z6 - Electric Purple (Anaerobic)
  'rgb(236, 72, 153)', // Z7 - Pink (Neuromuscular)
  'rgb(88, 28, 135)' // Z8 - Dark Purple (Anaerobic Capacity / Extra)
] as const

export const FALLBACK_ZONE_COLOR = 'rgb(156, 163, 175)' // Gray-400

/**
 * Get the color for a specific zone index (0-based)
 * @param index Zone index (0 = Z1, 1 = Z2, etc.)
 */
export function getZoneColor(index: number): string {
  return ZONE_COLORS[index] || FALLBACK_ZONE_COLOR
}
