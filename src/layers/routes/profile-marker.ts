import { Marker, type Map as MapLibreMap } from 'maplibre-gl';
import type { PointGeometry } from '@zlayer/contracts';
import type { MapLayerModule } from '../../core/map/layer';
import './profile.css';

/** A single DOM marker follows inspection without resubmitting route geometry. */
export function createProfileMarkerLayer(): MapLayerModule<PointGeometry['coordinates'] | undefined> {
  let map: MapLibreMap | undefined, marker: Marker | undefined;
  let coordinate: PointGeometry['coordinates'] | undefined;
  const render = () => {
    if (!marker || !map) return;
    if (coordinate) marker.setLngLat(coordinate).addTo(map);
    else marker.remove();
  };
  return {
    id: 'route-profile-marker', slot: 'annotation',
    mount(target) {
      map = target;
      const element = document.createElement('div');
      element.className = 'route-profile-marker';
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', 'Inspected route position');
      marker = new Marker({ element, subpixelPositioning: true });
      render();
    },
    update(next) { coordinate = next; render(); },
    unmount() { marker?.remove(); marker = undefined; map = undefined; },
  };
}
