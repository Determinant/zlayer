import { createTaskLimiter } from '../../../core/data/task-limiter';

// All clients/products share one inflation/validation slot. Two bounded compressed
// acquisitions may wait independently, so one cold response leaves room for a ready one.
// Controllers own foreground priority/cancellation; core owns both admissions.
export const loadForecast = createTaskLimiter(1);
export const acquireForecast = createTaskLimiter(2);
// A map wind interpolation keeps its boundary levels while inputs transfer.
// Its state has separate admission; individual inputs share acquireForecast
// with routes and scalar forecasts instead of occupying this slot for a route.
export const interpolateWind = createTaskLimiter(1);
