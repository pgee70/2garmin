import path from 'node:path'
import { isFit } from '../fit/codec'
import { convertTcxToFit, type TcxConversionOptions } from '../fit/tcx-to-fit'
import type { OriginalFile } from './client'

/** The original file cannot be turned into a FIT file (permanent failure). */
export class UnsupportedOriginalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedOriginalError'
  }
}

/**
 * Converts a Strava original upload to FIT: FIT files pass through
 * unchanged, TCX files are converted with the activity's sport type.
 */
export function originalToFit(original: OriginalFile, opts: TcxConversionOptions): Buffer {
  const ext = path.extname(original.fileName).toLowerCase()
  if (ext === '.fit' || isFit(original.data)) {
    if (!isFit(original.data))
      throw new UnsupportedOriginalError(`${original.fileName} is not a valid FIT file`)
    return original.data
  }
  if (ext === '.tcx') {
    try {
      return convertTcxToFit(original.data.toString('utf8'), opts).fit
    } catch (error) {
      throw new UnsupportedOriginalError(
        `Could not convert ${original.fileName}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  throw new UnsupportedOriginalError(
    `${original.fileName}: unsupported original file type "${ext || '(none)'}" (only FIT and TCX can be imported)`,
  )
}
