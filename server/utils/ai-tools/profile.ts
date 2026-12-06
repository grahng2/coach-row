import { tool } from 'ai'
import { z } from 'zod/v3'
import { userRepository } from '../repositories/userRepository'
import { sportSettingsRepository } from '../repositories/sportSettingsRepository'
import { dispatchTask } from '../task-dispatcher'
import { prisma } from '../../utils/db'
import { getStartOfDaysAgoUTC, getEndOfDayUTC } from '../../utils/date'
import { LBS_TO_KG } from '../number'
import type { AiSettings } from '../ai-user-settings'
import {
  isRowingSportProfile,
  resolveRowingZones,
  formatRowingZoneLines,
  formatDurationClock,
  formatRowingPace
} from '../../../shared/rowing'

/** Rowing extras for a sport profile: 2k reference + zones as split · W · spm · HR (no hand conversion needed). */
function rowingProfileExtras(s: any) {
  if (!isRowingSportProfile(s.types)) return {}
  const twoKSec = Number(s.zoneConfiguration?.rowing2kSec) || null
  const zones = resolveRowingZones({
    powerZones: s.powerZones,
    hrZones: s.hrZones,
    twoKSec,
    maxHr: s.maxHr
  })
  return {
    rowing_2k: twoKSec
      ? `${formatDurationClock(twoKSec)} (${formatRowingPace(twoKSec / 4)})`
      : null,
    rowing_zones:
      zones.powerZones || zones.hrZones
        ? formatRowingZoneLines(zones.powerZones, zones.hrZones)
        : null
  }
}

export const profileTools = (userId: string, timezone: string, aiSettings: AiSettings) => ({
  get_user_profile: tool({
    description: 'Get user profile details like FTP, Max HR, Weight, Age.',
    inputSchema: z.object({}),
    execute: async () => {
      const user = await userRepository.getById(userId)
      if (!user) return { error: 'Profile not found' }

      // Filter sensitive fields manually since repository returns full user
      // or we can just return what we need
      return {
        name: user.name,
        ftp: user.ftp,
        maxHr: user.maxHr,
        weight: user.weight,
        dob: user.dob,
        restingHr: user.restingHr,
        sex: user.sex,
        city: user.city,
        state: user.state,
        country: user.country,
        timezone: user.timezone,
        language: user.language,
        weightUnits: user.weightUnits,
        height: user.height,
        heightUnits: user.heightUnits,
        distanceUnits: user.distanceUnits,
        temperatureUnits: user.temperatureUnits,
        aiPersona: user.aiPersona
      }
    }
  }),

  generate_athlete_profile: tool({
    description:
      'Recalculate your athlete profile, FTP, and heart rate zones based on your most recent training data. Use this when the user says their fitness has changed or they want to update their zones.',
    inputSchema: z.object({}),
    needsApproval: false,
    execute: async () => {
      // Create a report record for tracking
      const report = await prisma.report.create({
        data: {
          userId,
          type: 'ATHLETE_PROFILE',
          status: 'PENDING',
          dateRangeStart: getStartOfDaysAgoUTC(timezone, 30),
          dateRangeEnd: getEndOfDayUTC(timezone, new Date())
        }
      })

      try {
        await dispatchTask(
          'generate-athlete-profile',
          {
            userId,
            reportId: report.id
          },
          {
            tags: [`user:${userId}`, 'manual-update'],
            concurrencyKey: userId
          }
        )
        return {
          success: true,
          message:
            'Athlete profile update has been started. Your zones and fitness metrics will be updated shortly.',
          job_type: 'report',
          job_id: report.id,
          report_id: report.id
        }
      } catch (e: any) {
        return { error: `Failed to trigger profile update: ${e.message}` }
      }
    }
  }),

  update_user_profile: tool({
    description:
      'Update user profile details like weight, height, FTP, resting HR, max HR, and location settings. Use this when the user says "Change my weight to X" or "Update my FTP".',
    inputSchema: z.object({
      weight: z.number().optional().describe('Weight in user preferred units'),
      height: z.number().optional().describe('Height in user preferred units (cm/in)'),
      ftp: z.number().optional().describe('Functional Threshold Power in Watts'),
      maxHr: z.number().optional().describe('Maximum Heart Rate in bpm'),
      restingHr: z.number().optional().describe('Resting Heart Rate in bpm'),
      lthr: z.number().optional().describe('Lactate Threshold Heart Rate in bpm'),
      city: z.string().optional(),
      state: z.string().optional(),
      country: z.string().optional(),
      language: z.string().optional(),
      sex: z
        .enum(['Male', 'Female', 'Other', 'M', 'F'])
        .optional()
        .describe('Sex assigned at birth / profile sex value'),
      gender: z
        .enum(['Male', 'Female', 'Other', 'M', 'F'])
        .optional()
        .describe('Alias for sex to support natural user wording'),
      aiPersona: z
        .string()
        .optional()
        .describe('Desired personality of the AI (e.g. Supportive, Aggressive, Professional)'),
      distanceUnits: z.enum(['Kilometers', 'Miles']).optional(),
      weightUnits: z.enum(['Kilograms', 'Pounds']).optional(),
      temperatureUnits: z.enum(['Celsius', 'Fahrenheit']).optional()
    }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async (data) => {
      try {
        const { gender, sex, ...rest } = data
        const normalizedSex = sex ?? gender
        const payload: any = normalizedSex ? { ...rest, sex: normalizedSex } : rest

        // Metric Conversion Handling
        if (payload.weight !== undefined || payload.height !== undefined) {
          const user = await userRepository.getById(userId)

          // Convert Weight to KG if provided in Pounds
          if (payload.weight !== undefined) {
            const weightUnits = payload.weightUnits || user?.weightUnits || 'Kilograms'
            if (weightUnits === 'Pounds') {
              payload.weight = payload.weight * LBS_TO_KG
            }
          }

          // Convert Height to CM if provided in Feet
          if (payload.height !== undefined) {
            const heightUnits = payload.heightUnits || user?.heightUnits || 'cm'
            if (heightUnits === 'ft/in') {
              payload.height = payload.height * 2.54
            }
          }
        }

        await userRepository.update(userId, payload)
        return {
          success: true,
          message: 'Profile updated successfully.',
          updated_fields: Object.keys(payload)
        }
      } catch (e: any) {
        return { error: `Failed to update profile: ${e.message}` }
      }
    }
  }),

  get_sport_settings: tool({
    description:
      'Get sport-specific profiles (e.g. Rowing vs Cycling FTP/Zones). Use this when the user asks about their sport settings or zones. Rowing profiles include the 2k reference and each zone as split /500m · watts · spm · HR, already converted: quote them, do not recompute.',
    inputSchema: z.object({}),
    execute: async () => {
      const settings = await sportSettingsRepository.getByUserId(userId)
      return {
        count: settings.length,
        profiles: (settings as any[]).map((s) => ({
          id: s.id,
          name: s.name,
          is_default: s.isDefault,
          sports: s.types,
          ftp: s.ftp,
          max_hr: s.maxHr,
          lthr: s.lthr,
          threshold_pace: s.thresholdPace,
          source: s.source,
          ...rowingProfileExtras(s)
        }))
      }
    }
  }),

  update_sport_settings: tool({
    description:
      'Update an existing sport profile (pass its id from get_sport_settings) or create a new one (name and types required). Changes FTP, max HR, LTHR, resting HR, threshold pace, name or types. It does NOT set rowing zones or the 2k reference: use apply_rowing_zones or log_rowing_test for that. Never call it just to read or check settings; use get_sport_settings.',
    inputSchema: z.object({
      id: z.string().optional().describe('Profile ID if updating existing, omit for new'),
      name: z.string().optional().describe('Name of the profile (e.g. Rowing, Running)'),
      types: z.array(z.string()).optional().describe('Activity types using this profile'),
      ftp: z.number().optional(),
      maxHr: z.number().optional(),
      lthr: z.number().optional(),
      thresholdPace: z.number().optional().describe('Pace in m/s'),
      restingHr: z.number().optional()
    }),
    needsApproval: async () => aiSettings.aiRequireToolApproval,
    execute: async (data) => {
      try {
        const { id, ...fields } = data
        const changed = Object.fromEntries(
          Object.entries(fields).filter(([, v]) => v !== undefined && v !== null)
        )
        if (!Object.keys(changed).length) {
          return {
            error:
              'No fields to change. To read settings use get_sport_settings; rowing zones/2k use apply_rowing_zones or log_rowing_test.'
          }
        }
        if (id) {
          const owned = await sportSettingsRepository.getByUserId(userId)
          if (!owned.some((s: any) => s.id === id)) {
            return { error: `Sport profile ${id} not found. Use get_sport_settings for valid ids.` }
          }
        } else if (!changed.name || !(changed.types as string[] | undefined)?.length) {
          return {
            error:
              'Creating a sport profile needs name and types. To update an existing one pass its id (from get_sport_settings).'
          }
        }

        const payload = id ? { id, ...changed } : { ...changed, source: 'manual' }
        const results = await sportSettingsRepository.upsertSettings(userId, [payload])
        const updated = results[0]

        if (!updated) {
          return { error: 'Failed to update sport settings: no result returned' }
        }

        return {
          success: true,
          message: `Sport profile "${updated.name}" ${id ? 'updated' : 'created'}.`,
          updated_fields: Object.keys(changed),
          profile: {
            id: updated.id,
            name: updated.name,
            ftp: updated.ftp,
            max_hr: updated.maxHr
          }
        }
      } catch (e: any) {
        return { error: `Failed to update sport settings: ${e.message}` }
      }
    }
  })
})
