import { createLayerStore } from '../layers/store';
import { uiRecord, type PersistentRecord } from '../storage/record';
import { GPS_MOTION_ACCURACY_METERS, GPS_MOTION_SAMPLE_MS, GPS_STALE_MS, readGpsFix, type GpsFix } from './position';
import { readSimulatorAttitude, readXPlaneFix, XPLANE_URL, type SimulatorAttitude } from './xplane';

export type GpsSource = 'device' | 'xplane';
export type GpsState = 'off' | 'acquiring' | 'waiting' | 'tracking' | 'stale' | 'denied' | 'unavailable' | 'unsupported' | 'insecure' | 'paused';
export type GpsSnapshot = { state: GpsState; fix: GpsFix | null; source?: GpsSource };
const RETRY_MS = 5000;
const ACQUISITION_MS = 15_000;
const MOTION_WINDOW_MS = 2000;
type Environment = {
  preference?: PersistentRecord<GpsSource>;
  connect?: (url: string) => WebSocket;
  geolocation: () => Pick<Geolocation, 'watchPosition' | 'clearWatch'> | undefined;
  secure: () => boolean;
  visibility: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'> | undefined;
  /** Monotonic seconds, shared with device-motion events. */
  now: () => number;
};

/** Only leased demand opens the selected watch or simulator connection. */
export function createGpsService(environment: Environment = {
  preference: uiRecord<GpsSource>('position-source', 'device', (value): value is GpsSource => value === 'device' || value === 'xplane'),
  connect: url => new WebSocket(url),
  geolocation: () => navigator.geolocation,
  secure: () => window.isSecureContext,
  visibility: typeof document === 'undefined' ? undefined : document,
  now: () => performance.now() / 1000,
}) {
  let source = environment.preference?.read() ?? 'device';
  const store = createLayerStore<GpsSnapshot>({ source, state: 'off', fix: null });
  let consumers = 0;
  let generation = 0;
  let cancel: (() => void) | undefined;
  // One deadline owns acquisition, fix expiry, or retry; no active watch can
  // wait forever for a browser callback (including its own timeout callback).
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryPending = false;
  let motionHistory: GpsFix[] = [];
  let simulatorAttitude: SimulatorAttitude | null = null;
  const needsLocation = () => consumers > 0;
  const publish = (change: Partial<GpsSnapshot>) => store.publish({ ...store.getSnapshot(), ...change, source });
  const clearTimer = () => { clearTimeout(timer); timer = undefined; retryPending = false; };
  const stop = () => {
    generation++;
    const previous = cancel;
    cancel = undefined;
    clearTimer();
    motionHistory = [];
    simulatorAttitude = null;
    previous?.();
  };
  const schedule = (session: number, delay: number, action: () => void) => {
    clearTimer();
    timer = setTimeout(() => {
      if (session !== generation) return;
      timer = undefined; retryPending = false;
      action();
    }, delay);
  };
  const unavailable = (session: number) => {
    if (session !== generation) return;
    motionHistory = [];
    // Repeated errors/invalid callbacks cannot postpone the existing retry.
    if (!retryPending) {
      schedule(session, RETRY_MS, () => start(true));
      retryPending = true;
    }
    publish({ state: store.getSnapshot().fix ? 'stale' : 'unavailable' });
  };
  const connectSimulator = (session: number) => {
    if (!environment.connect) { publish({ state: 'unsupported', fix: null }); return; }
    const socket = environment.connect(XPLANE_URL);
    cancel = () => socket.close();
    socket.binaryType = 'arraybuffer';
    const disconnected = () => {
      if (session !== generation) return;
      stop();
      unavailable(generation);
    };
    schedule(session, ACQUISITION_MS, disconnected);
    socket.onclose = socket.onerror = disconnected;
    socket.onopen = () => {
      if (session !== generation) return;
      clearTimer();
      if (!store.getSnapshot().fix) publish({ state: 'waiting' });
    };
    socket.onmessage = event => {
      if (session !== generation) return;
      const time = environment.now();
      const attitude = readSimulatorAttitude(event.data, time);
      if (attitude) {
        simulatorAttitude = attitude;
        return;
      }
      const fix = readXPlaneFix(event.data, { timestamp: Date.now(), time });
      if (!fix || fix.time <= (store.getSnapshot().fix?.time ?? -Infinity)) return;
      schedule(session, GPS_STALE_MS, () => publish({ state: 'stale' }));
      publish({ state: 'tracking', fix });
    };
  };
  const start = (retainFix = false) => {
    stop();
    if (!needsLocation()) { publish({ state: 'off', fix: null }); return; }
    if (environment.visibility?.hidden) { publish({ state: 'paused', fix: null }); return; }
    if (!environment.secure()) { publish({ state: 'insecure', fix: null }); return; }
    const session = generation;
    try {
      const fix = retainFix ? store.getSnapshot().fix : null;
      publish({ state: fix ? 'stale' : 'acquiring', fix });
      // Subscribers can release the last lease or replace this session.
      if (session !== generation) return;
      if (source === 'xplane') return connectSimulator(session);
      const api = environment.geolocation();
      if (!api) { publish({ state: 'unsupported', fix: null }); return; }
      schedule(session, ACQUISITION_MS, () => unavailable(session));
      const id = api.watchPosition(position => {
        if (session !== generation) return;
        const snapshot = store.getSnapshot();
        const clock = { timestamp: Date.now(), time: environment.now() };
        // Wall time and the monotonic clock can diverge during Android sleep or
        // a clock correction. Retain the last position, but not its ordering or
        // motion baseline in the new clock relationship.
        const previous = snapshot.fix;
        const clockChanged = previous !== null && Math.abs(
          clock.timestamp - clock.time * 1000 - (previous.timestamp - previous.time * 1000)) > 1000;
        if (clockChanged) {
          motionHistory = [];
          if (snapshot.state === 'tracking') publish({ state: 'stale' });
          if (session !== generation) return;
        }
        let origin = motionHistory[0] ?? null;
        for (const sample of motionHistory) {
          if (position.timestamp - sample.timestamp < MOTION_WINDOW_MS) break;
          origin = sample;
        }
        const fix = readGpsFix(position, clockChanged ? null : previous, clock, origin);
        if (!fix || (previous && (fix.timestamp === previous.timestamp || fix.time <= previous.time))) {
          if (store.getSnapshot().state !== 'tracking') unavailable(session);
          return;
        }
        // Keep a short, bounded sampling window. A fixed time baseline works at
        // high update rates and expires motion when the aircraft stops moving.
        motionHistory = motionHistory.filter(sample => (fix.time - sample.time) * 1000 <= GPS_STALE_MS);
        if ((fix.speed !== null && fix.speed < 1) || fix.accuracy > GPS_MOTION_ACCURACY_METERS) motionHistory = [];
        if (!motionHistory.length || (fix.time - motionHistory.at(-1)!.time) * 1000 >= GPS_MOTION_SAMPLE_MS) motionHistory.push(fix);
        // Stationary watches need not report periodically. Reacquire when the
        // source observation expires, preserving a clearly stale last position.
        schedule(session, Math.max(0, GPS_STALE_MS - (clock.time - fix.time) * 1000), () => start(true));
        publish({ state: 'tracking', fix });
      }, error => {
        if (session !== generation) return;
        if (error.code === 1) {
          stop();
          publish({ state: 'denied', fix: null });
        } else {
          unavailable(session);
        }
      }, { enableHighAccuracy: true, maximumAge: 0, timeout: ACQUISITION_MS });
      if (session === generation) cancel = () => api.clearWatch(id);
      else api.clearWatch(id);
    } catch {
      if (session !== generation) return;
      stop();
      unavailable(generation);
    }
  };
  const visibilityChanged = () => start();
  return {
    getSnapshot: store.getSnapshot,
    // Sample on the instrument clock. Attitude never wakes the map or extends a fix.
    getSimulatorAttitude: () => simulatorAttitude,
    subscribe: store.subscribe,
    setSource(next: GpsSource) {
      if (next === source) return;
      source = next;
      environment.preference?.write(source);
      start();
    },
    /** Keep location active until this consumer releases its lease. */
    acquire() {
      if (++consumers === 1) {
        environment.visibility?.addEventListener('visibilitychange', visibilityChanged);
        start();
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--consumers === 0) {
          environment.visibility?.removeEventListener('visibilitychange', visibilityChanged);
          start();
        }
      };
    },
    retry: () => start(true),
  };
}

export type GpsController = ReturnType<typeof createGpsService>;
export type GpsService = Omit<GpsController, 'setSource' | 'getSimulatorAttitude'>;
