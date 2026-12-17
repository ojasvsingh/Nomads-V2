// Reading a photo's capture date and GPS in the browser, shared by trip
// import and the memory form. Always run on the original file: resizing for
// upload strips this metadata.

import exifr from 'exifr'
import { pickTakenAt, pickLocation } from './photoGrouping'

// Raw values only: dates stay as the camera wrote them, with no time zone
// conversion. Only the blocks that hold capture dates and GPS are read.
export const EXIF_OPTIONS = {
  reviveValues: false,
  tiff: true,
  exif: true,
  gps: true,
  ifd1: false,
  interop: false,
  xmp: false,
  icc: false,
  iptc: false,
  jfif: false,
  ihdr: false
}

// { takenAt, location } for a photo; either may be null. Never throws: an
// unsupported format or missing metadata just means no date or GPS.
export async function readPhotoMetadata(file) {
  let exif = null
  try {
    exif = await exifr.parse(file, EXIF_OPTIONS)
  } catch {
    // no metadata
  }
  return { takenAt: pickTakenAt(exif), location: pickLocation(exif) }
}
