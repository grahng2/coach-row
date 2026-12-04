import { defineAsyncComponent } from 'vue'

type VueLeaflet = typeof import('@vue-leaflet/vue-leaflet')

let vueLeaflet: Promise<VueLeaflet> | undefined

// Loads leaflet (+ css and default-icon fix) only when a map actually renders,
// instead of in a global plugin that delayed app mount on every page.
function loadVueLeaflet() {
  vueLeaflet ??= (async () => {
    const L = await import('leaflet')
    await import('leaflet/dist/leaflet.css')

    const icon = L.Icon.Default.prototype as L.Icon.Default & { _getIconUrl?: string }
    delete icon._getIconUrl
    L.Icon.Default.mergeOptions({
      iconRetinaUrl: '/images/leaflet/marker-icon-2x.png',
      iconUrl: '/images/leaflet/marker-icon.png',
      shadowUrl: '/images/leaflet/marker-shadow.png'
    })

    return import('@vue-leaflet/vue-leaflet')
  })()
  return vueLeaflet
}

const lazy = <K extends keyof VueLeaflet>(name: K) =>
  defineAsyncComponent(() => loadVueLeaflet().then((m) => m[name] as any))

export const leafletComponents = {
  LMap: lazy('LMap'),
  LTileLayer: lazy('LTileLayer'),
  LPolyline: lazy('LPolyline'),
  LCircleMarker: lazy('LCircleMarker'),
  LMarker: lazy('LMarker'),
  LTooltip: lazy('LTooltip')
}
