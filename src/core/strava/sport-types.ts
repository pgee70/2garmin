// Strava sport types (https://support.strava.com/en-us/articles/15402005-supported-sport-types-on-strava)
// mapped to FIT sport / sub_sport values. Ported unchanged from
// strava-activities-bulk-exporter-for-garmin-connect (Library/SportTypes.ts).
//
// The selected sport type drives both the Strava activity search filter
// (sport_type URL parameter) and the sport recorded in generated FIT files.

export interface SportType {
  /** Value used in Strava's sport_type filter. */
  stravaType: string
  label: string
  fitSport: number
  fitSubSport: number
}

export const SPORT_TYPES: SportType[] = [
  // foot sports
  { stravaType: 'Run', label: 'Run', fitSport: 1, fitSubSport: 0 },
  { stravaType: 'Hike', label: 'Hike', fitSport: 17, fitSubSport: 0 },
  { stravaType: 'TrailRun', label: 'Trail Run', fitSport: 1, fitSubSport: 3 },
  { stravaType: 'Wheelchair', label: 'Wheelchair', fitSport: 65, fitSubSport: 0 },
  { stravaType: 'Walk', label: 'Walk', fitSport: 11, fitSubSport: 0 },
  // cycle sports
  { stravaType: 'Ride', label: 'Ride', fitSport: 2, fitSubSport: 7 },
  { stravaType: 'EBikeRide', label: 'E-Bike Ride', fitSport: 21, fitSubSport: 28 },
  { stravaType: 'MountainBikeRide', label: 'Mountain Bike Ride', fitSport: 2, fitSubSport: 8 },
  { stravaType: 'EMountainBikeRide', label: 'E-Mountain Bike Ride', fitSport: 21, fitSubSport: 47 },
  { stravaType: 'GravelRide', label: 'Gravel Ride', fitSport: 2, fitSubSport: 46 },
  { stravaType: 'Velomobile', label: 'Velomobile', fitSport: 2, fitSubSport: 0 },
  { stravaType: 'Handcycle', label: 'Handcycle', fitSport: 2, fitSubSport: 12 },
  // water sports
  { stravaType: 'Canoeing', label: 'Canoe', fitSport: 88, fitSubSport: 0 },
  { stravaType: 'StandUpPaddling', label: 'Stand Up Paddling', fitSport: 37, fitSubSport: 0 },
  { stravaType: 'Kayaking', label: 'Kayak', fitSport: 41, fitSubSport: 0 },
  { stravaType: 'Surfing', label: 'Surf', fitSport: 38, fitSubSport: 0 },
  { stravaType: 'Kitesurf', label: 'Kitesurf', fitSport: 44, fitSubSport: 0 },
  { stravaType: 'Swim', label: 'Swim', fitSport: 5, fitSubSport: 0 },
  { stravaType: 'Rowing', label: 'Rowing', fitSport: 4, fitSubSport: 14 },
  { stravaType: 'Windsurf', label: 'Windsurf', fitSport: 43, fitSubSport: 0 },
  { stravaType: 'Sail', label: 'Sailing', fitSport: 32, fitSubSport: 0 },
  // winter sports
  { stravaType: 'IceSkate', label: 'Ice Skate', fitSport: 33, fitSubSport: 0 },
  { stravaType: 'NordicSki', label: 'Nordic Ski', fitSport: 12, fitSubSport: 0 },
  { stravaType: 'AlpineSki', label: 'Alpine Ski', fitSport: 13, fitSubSport: 0 },
  { stravaType: 'Snowboard', label: 'Snowboard', fitSport: 14, fitSubSport: 0 },
  { stravaType: 'BackcountrySki', label: 'Backcountry Ski', fitSport: 13, fitSubSport: 37 },
  { stravaType: 'Snowshoe', label: 'Snowshoe', fitSport: 35, fitSubSport: 0 },
  // other sports
  { stravaType: 'Workout', label: 'Workout', fitSport: 10, fitSubSport: 0 },
  { stravaType: 'Golf', label: 'Golf', fitSport: 25, fitSubSport: 0 },
  { stravaType: 'Badminton', label: 'Badminton', fitSport: 64, fitSubSport: 95 },
  { stravaType: 'Elliptical', label: 'Elliptical', fitSport: 4, fitSubSport: 15 },
  { stravaType: 'Basketball', label: 'Basketball', fitSport: 6, fitSubSport: 0 },
  { stravaType: 'InlineSkate', label: 'Inline Skate', fitSport: 30, fitSubSport: 0 },
  { stravaType: 'Skateboard', label: 'Skateboarding', fitSport: 0, fitSubSport: 0 },
  { stravaType: 'Tennis', label: 'Tennis', fitSport: 8, fitSubSport: 0 },
  { stravaType: 'StairStepper', label: 'Stair Stepper', fitSport: 4, fitSubSport: 16 },
  { stravaType: 'Padel', label: 'Padel', fitSport: 64, fitSubSport: 85 },
  { stravaType: 'RockClimbing', label: 'Rock Climb', fitSport: 31, fitSubSport: 0 },
  { stravaType: 'Soccer', label: 'Football (Soccer)', fitSport: 7, fitSubSport: 0 },
  { stravaType: 'Pickleball', label: 'Pickleball', fitSport: 64, fitSubSport: 84 },
  { stravaType: 'WeightTraining', label: 'Weight Training', fitSport: 10, fitSubSport: 20 },
  { stravaType: 'Volleyball', label: 'Volleyball', fitSport: 75, fitSubSport: 0 },
  { stravaType: 'RollerSki', label: 'Roller Ski', fitSport: 12, fitSubSport: 42 },
  { stravaType: 'Squash', label: 'Squash', fitSport: 64, fitSubSport: 94 },
  { stravaType: 'Crossfit', label: 'Crossfit', fitSport: 10, fitSubSport: 26 },
  { stravaType: 'Yoga', label: 'Yoga', fitSport: 10, fitSubSport: 43 },
  { stravaType: 'Dance', label: 'Dance', fitSport: 83, fitSubSport: 0 },
  { stravaType: 'TableTennis', label: 'Table Tennis', fitSport: 64, fitSubSport: 97 },
  { stravaType: 'Pilates', label: 'Pilates', fitSport: 4, fitSubSport: 44 },
  { stravaType: 'Racquetball', label: 'Racquetball', fitSport: 64, fitSubSport: 96 },
  { stravaType: 'HighIntensityIntervalTraining', label: 'HIIT', fitSport: 62, fitSubSport: 70 },
  { stravaType: 'Cricket', label: 'Cricket', fitSport: 71, fitSubSport: 0 },
]

export const DEFAULT_SPORT_TYPE = 'Rowing'

/** The sport type for a Strava type string, falling back to the default (Rowing). */
export function sportType(value: string | undefined): SportType {
  return (
    SPORT_TYPES.find(s => s.stravaType === value) ??
    SPORT_TYPES.find(s => s.stravaType === DEFAULT_SPORT_TYPE)!
  )
}
