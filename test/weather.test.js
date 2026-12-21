import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fromOpenMeteo,
  overcastOf,
  fogDensityFor,
  windVector,
  applyWeatherUniforms,
  weatherUniforms,
  PRESETS,
  CLEAR,
  WEATHER_MODES,
} from '../src/scene/weather.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test('live weather: snow falls, and only settles when it is cold', () => {
  const cold = fromOpenMeteo({
    weather_code: 73,
    temperature_2m: -4,
    cloud_cover: 100,
    snow_depth: 0,
    wind_speed_10m: 3,
    wind_direction_10m: 300,
    visibility: 2000,
    is_day: 1,
  });
  assert.equal(cold.label, 'Snow');
  assert.ok(cold.snow > 0.5);
  assert.equal(cold.rain, 0);
  assert.ok(cold.snowCover > 0.8);
  assert.equal(cold.visibility, 2000);
  assert.equal(cold.wind, 3);
  assert.equal(cold.isDay, true);

  const warm = fromOpenMeteo({ weather_code: 73, temperature_2m: 5 });
  assert.ok(warm.snow > 0.5, 'still falls');
  assert.equal(warm.snowCover, 0, 'but melts as it lands');

  // Snow already on the ground shows whatever the temperature.
  const lying = fromOpenMeteo({ weather_code: 0, temperature_2m: 6, snow_depth: 0.1 });
  assert.equal(lying.snow, 0);
  assert.equal(lying.snowCover, 1);
});

test('live weather: rain wets the ground, thunderstorms flash, fog limits visibility', () => {
  const rain = fromOpenMeteo({ weather_code: 63, temperature_2m: 12, cloud_cover: 40 });
  assert.equal(rain.label, 'Rain');
  near(rain.rain, 0.65);
  assert.equal(rain.snowCover, 0);
  assert.equal(rain.wet, 1);
  assert.ok(rain.cloud >= 0.9, 'falling rain means a grey sky, whatever the cover figure');
  near(fromOpenMeteo({ weather_code: 51 }).wet, 0.8);

  assert.equal(fromOpenMeteo({ weather_code: 95 }).storm, 1);
  assert.equal(fromOpenMeteo({ weather_code: 63 }).storm, 0);

  const fog = fromOpenMeteo({ weather_code: 45, visibility: 150 });
  assert.ok(fog.fog > 0.5);
  assert.equal(fog.visibility, 150);

  const clear = fromOpenMeteo({ weather_code: 0, cloud_cover: 5, temperature_2m: 8, is_day: 0 });
  assert.deepEqual([clear.rain, clear.snow, clear.fog, clear.storm, clear.wet, clear.snowCover], [0, 0, 0, 0, 0, 0]);
  near(clear.cloud, 0.05);
  assert.equal(clear.tempC, 8);
  assert.equal(clear.isDay, false);
});

test('live weather: missing or odd fields fall back safely', () => {
  const w = fromOpenMeteo({});
  assert.equal(w.label, 'Unknown');
  for (const k of ['cloud', 'rain', 'snow', 'fog', 'storm', 'wind', 'windDir', 'snowCover', 'wet']) {
    assert.ok(Number.isFinite(w[k]), k);
  }
  assert.equal(w.visibility, null);
  assert.equal(w.tempC, null);
  assert.equal(w.isDay, null);
  assert.equal(fromOpenMeteo({ weather_code: 3 }).cloud, 0.95, 'overcast without a cover figure');
  assert.equal(fromOpenMeteo({ weather_code: 0, visibility: 0 }).visibility, null);
  assert.equal(fromOpenMeteo({ weather_code: '73' }).snow, 0, 'strings are not codes');
});

test('overcast: clear keeps the sun, any rain, snow, fog or storm turns it grey', () => {
  assert.equal(overcastOf(CLEAR), 0);
  assert.equal(overcastOf({ ...CLEAR, cloud: 0.4 }), 0, 'a few clouds keep the sun');
  assert.ok(overcastOf(PRESETS.cloudy) > 0.7);
  for (const k of ['rain', 'storm', 'snow', 'fog']) assert.ok(overcastOf(PRESETS[k]) >= 0.7, k);
  assert.equal(overcastOf(PRESETS.storm), 1);
});

test('fog density: thicker the lower the visibility, never thinner than the base', () => {
  const base = 0.0012;
  assert.equal(fogDensityFor(CLEAR, base), base);
  near(fogDensityFor({ ...CLEAR, visibility: 175 }, base), 0.01);
  assert.equal(fogDensityFor({ ...CLEAR, visibility: 50000 }, base), base);
  assert.ok(fogDensityFor(PRESETS.fog, base) > fogDensityFor(PRESETS.snow, base));
  assert.ok(fogDensityFor(PRESETS.snow, base) > fogDensityFor(PRESETS.rain, base));
  assert.ok(fogDensityFor(PRESETS.rain, base) > 1.5 * base, 'rain hazes the view');
  assert.ok(fogDensityFor({ ...CLEAR, rain: 0.7, visibility: 20000 }, base) > 1.5 * base, 'even with long reported visibility');
});

test('wind vector points where the wind blows to', () => {
  const [x, z] = windVector({ wind: 10, windDir: 270 }); // from the west, so it blows east (+x)
  near(x, 10);
  near(z, 0);
  const [x2, z2] = windVector({ wind: 5, windDir: 0 }); // from the north, so it blows south (+z)
  near(x2, 0);
  near(z2, 5);
  assert.deepEqual(windVector(CLEAR).map(Math.abs), [0, 0]);
});

test('presets: every menu mode has a state, and clear is the original look', () => {
  for (const [id, label] of WEATHER_MODES) {
    assert.ok(label, id);
    if (id !== 'live') assert.ok(PRESETS[id], id);
  }
  assert.equal(PRESETS.clear, CLEAR);
  for (const [k, v] of Object.entries(CLEAR)) if (typeof v === 'number') assert.equal(v, 0, k);
  for (const [id, w] of Object.entries(PRESETS)) {
    for (const k of ['cloud', 'rain', 'snow', 'fog', 'snowCover', 'wet']) assert.ok(w[k] >= 0 && w[k] <= 1, `${id}.${k}`);
  }

  applyWeatherUniforms(PRESETS.snow);
  assert.equal(weatherUniforms.uSnowCover.value, 1);
  assert.ok(weatherUniforms.uOvercast.value > 0.7);
  applyWeatherUniforms(CLEAR);
  assert.deepEqual(
    Object.values(weatherUniforms).map((u) => u.value),
    [0, 0, 0, 0],
    'clear leaves every material exactly as before',
  );
});
