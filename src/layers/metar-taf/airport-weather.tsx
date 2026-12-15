import { Fragment, useMemo } from 'react';
import type { AirportStations, GeoPointFeature } from '@zlayer/contracts';
import { featureKey, isAirportFeature, preferredWeatherStationId } from '@zlayer/domain';
import { METAR_REFRESH_MS, type MetarClient } from './metar/client';
import { metarReportSummary } from './metar/summary';
import { tafReportSummary } from './taf/summary';
import { MetarReportView } from './metar/report';
import { getTafClient, TAF_REFRESH_MS } from './taf/client';
import { TafReportView } from './taf/report';
import { StationWeather, type ReportStatusListener } from './station-weather';
import { nearbyStations } from './nearby-stations';

export type WeatherStationReference = { snapshot?: AirportStations; loading: boolean; error?: string };

/** Reset both station selections when the selected airport changes. */
export function AirportWeather({ feature, client, airportStations, active = true, revision, onStatus }: {
  feature: GeoPointFeature; client: MetarClient; active?: boolean;
  airportStations?: WeatherStationReference | undefined;
  revision?: string | undefined;
  onStatus?: ReportStatusListener | undefined;
}) {
  const catalog = airportStations?.snapshot;
  const [longitude, latitude] = feature.geometry.coordinates;
  const ownId = preferredWeatherStationId(feature);
  const stations = useMemo(() => {
    const references = [...catalog?.stations ?? [], ...catalog?.usStations ?? []];
    return { METAR: nearbyStations([longitude, latitude], references, 'METAR', ownId),
      TAF: nearbyStations([longitude, latitude], references, 'TAF', ownId) };
  }, [catalog, longitude, latitude, ownId]);
  if (!isAirportFeature(feature)) return null;
  const tafClient = typeof window === 'undefined' ? undefined : getTafClient();
  const reference = { stationsLoading: airportStations?.loading ?? false,
    stationsError: !catalog ? airportStations?.error ?? 'Station reference not available'
      : catalog.usStations === undefined ? 'Station reference is incomplete' : undefined };
  return <Fragment key={featureKey(feature)}>
    <StationWeather feature={feature} client={client} active={active} revision={revision} name="METAR" intervalMs={METAR_REFRESH_MS} onStatus={onStatus}
      stations={stations.METAR} {...reference} refreshStations={(ids, signal) => client.refresh(ids, signal)} summarize={metarReportSummary} View={MetarReportView} />
    <StationWeather feature={feature} client={tafClient} active={active} name="TAF" intervalMs={TAF_REFRESH_MS} onStatus={onStatus}
      stations={stations.TAF} {...reference} refreshStations={(ids, signal) => tafClient?.refresh(ids, signal)} summarize={tafReportSummary} View={TafReportView} />
  </Fragment>;
}
