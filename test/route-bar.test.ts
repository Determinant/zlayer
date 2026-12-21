import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRouteResolver, emptyRoutePlan, routeDraftFromText } from '@zlayer/domain';

// Browser tests cover the styles; the server-rendering checks only need the markup.
const loader = registerHooks({ resolve(specifier, context, next) {
  return specifier.endsWith('.css') ? { url: 'data:text/javascript,export{}', shortCircuit: true } : next(specifier, context);
} });
const { RouteBar } = await import('../src/layers/routes/bar');
const { RouteNavLog } = await import('../src/layers/routes/navlog');
const { useRouteFlight } = await import('../src/layers/routes/use-route-flight');
loader.deregister();

const noop = () => {};

test('procedure tokens retain filing text and explain the transition and preview limitations', () => {
  const plan = { ...emptyRoutePlan('KSJC SPTNS1 VLREE'), procedures: [{ tokenIndex: 1, ident: 'SPTNS1',
    kind: 'departure' as const, airport: 'SJC', transition: 'VLREE', points: [], partial: false }] };
  const html = renderToStaticMarkup(createElement(RouteBar, { ...props, plan }));
  assert.match(html, /SPTNS1 · SID · SJC · VLREE transition · waypoint preview/);
  assert.match(html, /<strong>SPTNS1<\/strong>/);
  assert.match(html, /paths and restrictions depend on the available procedure data/);
});
const props: ComponentProps<typeof RouteBar> = {
  plan: emptyRoutePlan('KSFO BAD KSJC'), status: 'ready', pending: false,
  catalog: { schemaVersion: 1, revision: '2026-09-03', generatedAt: '2026-09-16T00:00:00Z', charts: [], navigation: [], weather: [] },
  update: noop, onFit: noop,
};

test('altitude settings can only be cleared with complete, settled references and a resolved route', () => {
  const resolve = createRouteResolver([]);
  const build = (text: string) => resolve({ ...routeDraftFromText(text), profile: {
    cruiseAltitudeFt: 5500, crossings: [{ point: 'missing', relation: 'at', altitudeFt: 3500 }], legs: [],
  } });
  const plan = build('350000N1190535W 360000N1200000W');
  const html = renderToStaticMarkup(createElement(RouteBar, { ...props, plan }));
  assert.doesNotMatch(html, /Route navigation log|Clear unmatched/);
  function OpenLog({ plan, status, pending }: typeof props) {
    const flight = useRouteFlight(plan, undefined, status !== 'ready');
    return createElement(RouteNavLog, { plan, status, pending, flight, open: true, model: null, id: 'log', onToggle: noop, onEditDraft: noop });
  }
  const render = (patch: Partial<typeof props>) => renderToStaticMarkup(createElement(OpenLog, { ...props, plan, ...patch }));
  assert.match(render({}), /Clear unmatched/);
  for (const html of [render({ pending: true }), render({ status: 'loading' }), render({ status: 'error' }),
    render({ status: 'partial' }), render({ plan: build('350000N1190535W BAD 360000N1200000W') })]) {
    assert.match(html, /cannot be checked/);
    assert.doesNotMatch(html, /Clear unmatched/);
  }
});

test('route tokens show only their identifier while retaining accessible actions', () => {
  const html = renderToStaticMarkup(createElement(RouteBar, props));
  const tokens = [...html.matchAll(/<button\b(?=[^>]*\bclass="route-token\b)[^>]*>(.*?)<\/button>/g)];
  assert.deepEqual(tokens.map(match => match[1]), ['<strong>KSFO</strong>', '<strong>BAD</strong>', '<strong>KSJC</strong>']);
  for (const [token] of tokens) {
    assert.match(token, /aria-haspopup="menu"/);
    assert.match(token, /Click or tap for actions; drag to scroll; hold then drag to reorder/);
  }
});

test('GPS tokens resolve while named tokens stay pending until navigation loading finishes', () => {
  const plan = createRouteResolver([])('350000N1190535W TEST 360000N1200000W');
  const loading = renderToStaticMarkup(createElement(RouteBar, { ...props, plan, status: 'loading' }));
  assert.match(loading, /TEST · Resolving route entry/);
  assert.doesNotMatch(loading, /aria-invalid="true"/);
  assert.doesNotMatch(loading, /350000N1190535W · Resolving route entry/);
  assert.doesNotMatch(loading, /<button[^>]*disabled=""[^>]*aria-label="Fit route on map"/);
  const failed = renderToStaticMarkup(createElement(RouteBar, { ...props, plan, status: 'error' }));
  assert.match(failed, /TEST · Invalid or unknown route entry/);
});

test('TEC stays one route token with published restrictions in expandable details', () => {
  const plan = { ...emptyRoutePlan('KSNA CSTQ1 KBUR'), distanceNm: 80, tecRoutes: [{ tokenIndex: 1, children: [], route: {
    id: 'preferred-route:SNA:BUR:TEC:1', originId: 'SNA', destinationId: 'BUR', routeType: 'TEC', routeNumber: 1,
    designator: 'CSTQ1', route: 'SLI V23 POPPR SMO SILEX', altitude: 'PQ40', segments: [],
  } }] };
  const html = renderToStaticMarkup(createElement(RouteBar, { ...props, plan }));
  const tokens = [...html.matchAll(/<button\b(?=[^>]*\bclass="route-token\b)[^>]*>(.*?)<\/button>/g)];
  assert.deepEqual(tokens.map(match => match[1]), ['<strong>KSNA</strong>', '<strong>CSTQ1</strong>', '<strong>KBUR</strong>']);
  assert.match(html, /CSTQ1 · TEC · SNA → BUR/);
  assert.match(html, /<details class="route-summary">/);
  assert.match(html, /aria-label="TEC route details and published conditions"/);
  assert.match(html, /CSTQ1: SLI V23 POPPR SMO SILEX/);
  assert.match(html, /Altitude: PQ40/);
  assert.match(html, /eligibility and ATC clearance are not verified/);
});

test('route errors have an accessible expandable control containing every explanation', () => {
  const plan = { ...props.plan, issues: [
    { tokenIndex: 1, token: 'BAD', code: 'waypoint-not-found' as const, message: 'BAD is not a known waypoint' },
    { tokenIndex: 2, token: 'V25', code: 'airway-no-path' as const, message: 'V25 does not connect the selected endpoints' },
  ] };
  const html = renderToStaticMarkup(createElement(RouteBar, { ...props, plan }));
  assert.match(html, /<details class="route-summary is-error">/);
  assert.match(html, /<summary aria-label="Route issues \(2\): BAD is not a known waypoint"/);
  assert.match(html, /<li>BAD is not a known waypoint<\/li>/);
  assert.match(html, /<li>V25 does not connect the selected endpoints<\/li>/);
});

test('partial and unavailable route data show an actionable warning even without token errors', () => {
  const partial = renderToStaticMarkup(createElement(RouteBar, { ...props, status: 'partial' }));
  assert.match(partial, /Some route data is unavailable; the route may be incomplete/);
  const unavailable = renderToStaticMarkup(createElement(RouteBar, { ...props, status: 'error' }));
  assert.match(unavailable, /Connect to download the FAA index/);
});
