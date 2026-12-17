// Loads maplibre-gl on first use and shares it between every map
// (the trip Map tab and the trip replay).
//
// maplibre-gl is large, so it's only fetched when a map is first shown.
// v6 is ESM-only with named exports (no default export). Its worker is a
// separate file that Vite can't find on its own, so its URL is handed over
// explicitly.

let maplibrePromise = null

export function loadMaplibre() {
  maplibrePromise ??= Promise.all([
    import('maplibre-gl'),
    import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
    import('maplibre-gl/dist/maplibre-gl.css')
  ]).then(([maplibregl, worker]) => {
    maplibregl.setWorkerUrl(worker.default)
    return maplibregl
  }).catch((err) => {
    maplibrePromise = null // let a later attempt try again
    throw err
  })
  return maplibrePromise
}

export const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron'
