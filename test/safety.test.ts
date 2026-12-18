import test from 'node:test';
import assert from 'node:assert/strict';
import { attention, brief, dangerCaution, level, terrainOf, weatherOf, family } from '../web/src/safety.ts';
import type { Brief, Caution, Danger, Terrain } from '../web/src/safety.ts';

const winter = new Date('2026-01-15T12:00:00');
const summer = new Date('2026-07-15T12:00:00');
const titles = (b: Brief): string[] => b.cautions.map((c) => c.title);
const musts = (b: Brief): string[] => b.kit.filter((k) => k.must).map((k) => k.name);
/** A line with nothing steep under it, taking `hours`. */
const flat = (hours: number): Terrain => ({
  over30: 0,
  over40: 0,
  aspects: [],
  touched: [],
  lo: Infinity,
  hi: -Infinity,
  step: 20,
  steepest: 10,
  hours,
  max: 1500,
  gain: 500,
});

test('level: the grade decides, and what makes it harder is said', () => {
  const easy = level({
    activities: ['skitouring'],
    ratings: { ski_rating: '1.2', ski_exposition: 'E1' },
    height_diff_up: 800,
  });
  assert.equal(easy.rank, 0);
  const exposed = level({ activities: ['skitouring'], ratings: { ski_rating: '2.3', ski_exposition: 'E3' } });
  assert.equal(exposed.rank, 2);
  assert.match(exposed.why.join(' '), /mortelle/);
  assert.equal(level({ activities: ['hiking'], ratings: { hiking_rating: 'T2' } }).rank, 0);
  assert.equal(level({ activities: ['hiking'], ratings: { hiking_rating: 'T2' }, height_diff_up: 1500 }).rank, 1);
  assert.equal(level({ activities: ['hiking'], ratings: { hiking_rating: 'T4' } }).rank, 2);
  assert.equal(level({ activities: ['snow_ice_mixed'], ratings: { global_rating: 'F+' } }).rank, 1); // never beginner terrain
  assert.equal(
    level({ activities: ['snow_ice_mixed'], ratings: { global_rating: 'TD', engagement_rating: 'V' } }).rank,
    2,
  );
  assert.equal(level({ activities: ['hike'] }).rank, null); // a drawn line: nothing grades it
  assert.match(
    level({ activities: ['mountain_biking'], ratings: { mtb_down_rating: 'V3' } }).why.join(' '),
    /V3, sur une échelle de V1 à V5/,
  );
});

test('a summer path under winter snow is no beginner terrain, whatever its grade', () => {
  const doc = { activities: ['hiking'], ratings: { hiking_rating: 'T2' }, elevation_max: 2500 };
  const cold = brief(doc, { date: winter }).level;
  assert.equal(cold.rank, 1);
  assert.match(cold.why.join(' '), /itinéraire d’hiver/);
  assert.equal(brief(doc, { date: summer }).level.rank, 0);
});

test('terrainOf: metres of line on 30° and more, their aspects and altitudes', () => {
  const line: [d: number, slope: number, aspect: string][] = [
    [0, 10, 'N'],
    [100, 32, 'NE'],
    [200, 41, 'NE'],
    [300, 12, 'E'],
    [400, 5, 'E'],
  ];
  const samples = line.map(([d, slope, aspect], i) => ({
    d,
    part: 0,
    e: 2000 + i * 50,
    slope,
    aspect,
    lng: 6 + i / 1000,
    lat: 45,
  }));
  const t = terrainOf(samples, { steepest: 41, hours: 3, max: 2200, gain: 200 });
  assert.ok(t);
  assert.equal(t.over30, 300); // the steps touching the 32° and 41° samples
  assert.equal(t.over40, 200);
  assert.deepEqual(t.aspects, ['NE', 'E']);
  assert.deepEqual([t.lo, t.hi], [2000, 2150]);
  assert.equal(t.lon, 6.004); // the forecast is asked for the highest point
  assert.equal(t.step, 100);
});

test('a line the terrain model gave nothing for says nothing about its slopes', () => {
  const stats = { steepest: 0, hours: 3, max: 0, gain: 0 };
  assert.equal(terrainOf([], stats), null);
  const b = brief({ activities: ['skitouring'], ratings: { ski_rating: '2.1' } }, { terrain: null, date: winter });
  assert.ok(!b.cautions.some((c) => /reste sous 30°/.test(c.text)));
  // When it did read the line, the brief says how closely.
  const read = brief({ activities: ['skitouring'] }, { terrain: flat(3), date: winter });
  assert.match(
    read.cautions.find((c) => c.title === 'Des pentes au-dessus de la ligne')?.text ?? '',
    /tous les 20 m environ/,
  );
});

test('a ski tour: transceiver, shovel and probe first, avalanche terrain named', () => {
  const doc = {
    activities: ['skitouring'],
    ratings: { ski_rating: '2.3', ski_exposition: 'E1' },
    elevation_max: 2553,
    orientations: ['E'],
    lat: 46.08,
    lon: 6.95,
  };
  const terrain = {
    over30: 1200,
    over40: 0,
    aspects: ['E'],
    touched: ['E'],
    lo: 2100,
    hi: 2500,
    step: 20,
    steepest: 36,
    hours: 5,
    max: 2553,
    gain: 1250,
  };
  const b = brief(doc, { terrain, date: winter });
  assert.equal(family(doc), 'snow');
  assert.deepEqual(
    b.kit.slice(0, 3).map((k) => k.name),
    ['DVA (détecteur de victimes d’avalanche)', 'Pelle', 'Sonde'],
  );
  const [first] = b.cautions;
  assert.ok(first);
  assert.equal(first.title, 'Terrain avalancheux');
  assert.match(first.text, /1\.2 km.*orientées E.*36° au plus raide/);
  assert.ok(titles(b).includes('Lis le bulletin d’avalanche'));
  // A helmet is not optional on skis or on a T4 hike; on snowshoes it is listed, for steep ground.
  assert.ok(musts(b).includes('Casque'));
  assert.ok(
    musts(brief({ activities: ['hiking'], ratings: { hiking_rating: 'T4' } }, { date: summer })).includes('Casque'),
  );
  const shoes = brief({ activities: ['snowshoeing'], ratings: {} }, { date: winter });
  assert.ok(shoes.kit.some((k) => k.name === 'Casque') && !musts(shoes).includes('Casque'));
  assert.equal(b.level.rank, 1);
  assert.ok(b.bulletin);
});

test('a glacier and a steep ski route add their gear', () => {
  const b = brief(
    {
      activities: ['skitouring'],
      ratings: { ski_rating: '4.1' },
      elevation_max: 3800,
      live: { glacier_gear: 'crevasse_rescue_gear' },
    },
    { date: winter },
  );
  assert.ok(titles(b).includes('Glacier'));
  assert.ok(musts(b).some((n) => n.startsWith('Matériel de glacier')));
  assert.ok(musts(b).includes('Piolet et crampons'));
  const unknown = brief({ activities: ['skitouring'], ratings: {}, elevation_max: 3400, live: {} }, { date: winter });
  assert.ok(titles(unknown).includes('Peut-être un glacier'));
  assert.ok(
    !titles(
      brief({ activities: ['skitouring'], elevation_max: 3400, live: { glacier_gear: 'no' } }, { date: winter }),
    ).some((t) => /glacier/i.test(t)),
  );
});

test('a hike: winter kit when the path is under snow, thunderstorms in summer', () => {
  const doc = { activities: ['hiking'], ratings: { hiking_rating: 'T2' }, elevation_max: 2100 };
  const cold = brief(doc, { date: winter });
  assert.equal(cold.cautions[0]?.title, 'Sous la neige à cette période');
  assert.ok(musts(cold).includes('DVA (détecteur de victimes d’avalanche)'));
  const warm = brief(doc, { date: summer });
  assert.ok(!musts(warm).includes('DVA (détecteur de victimes d’avalanche)'));
  assert.ok(titles(warm).includes('Orages de l’après-midi'));
  assert.ok(!warm.bulletin);
});

test('daylight: a line longer than the day says so, read from any time zone', () => {
  const doc = { activities: ['hiking'], lat: 45.9, lon: 6.9 };
  const tz = process.env.TZ;
  try {
    // From Los Angeles or Tokyo, Chamonix's sun sets before it rises on the clock.
    for (const zone of ['Europe/Paris', 'America/Los_Angeles', 'Asia/Tokyo']) {
      process.env.TZ = zone;
      const day = new Date(2026, 0, 15, 12);
      assert.ok(titles(brief(doc, { terrain: flat(9), date: day })).includes('Plus long que le jour'), zone);
      assert.ok(!titles(brief(doc, { terrain: flat(2), date: day })).some((t) => /jour|tôt/i.test(t)), zone);
    }
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

test('weather: Open-Meteo days become warnings', () => {
  const meteo = {
    daily: {
      time: ['2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16', '2026-01-17'],
      weather_code: [73, 73, 3, 0, 96],
      temperature_2m_max: [-6, -7, -9, -1, 2],
      temperature_2m_min: [-10, -12, -18, -9, -3],
      wind_gusts_10m_max: [30, 40, 85, 20, 25],
      snowfall_sum: [18, 9, 2, 0, 0],
      rain_sum: [0, 0, 0, 0, 0],
    },
    hourly: { freezing_level_height: Array.from({ length: 120 }, (_, i) => (i >= 72 && i < 96 ? 2800 : 1500)) },
  };
  const w = weatherOf(meteo);
  assert.deepEqual(
    w.days.map((d) => d.name),
    ['aujourd’hui', 'demain', 'samedi'],
  );
  assert.equal(w.recentSnow, 29); // two days past and today's forecast
  assert.equal(w.days[1]?.zero, 2800);
  const b = brief(
    { activities: ['skitouring'], ratings: { ski_rating: '2.1' }, elevation_max: 2500 },
    { weather: w, date: winter },
  );
  for (const t of ['Orages', 'Neige fraîche', 'Vent fort', 'Dégel jusqu’en haut', 'Très froid'])
    assert.ok(titles(b).includes(t), t);
  assert.equal(b.cautions.find((c) => c.title === 'Vent fort')?.tone, 'danger');
  assert.match(
    b.cautions.find((c) => c.title === 'Neige fraîche')?.text ?? '',
    /29 cm .*celle d’aujourd’hui est une prévision/,
  );
  assert.match(b.cautions.find((c) => c.title === 'Très froid')?.text ?? '', /^−18 °C au sommet/);
  assert.ok(b.cautions.findIndex((c) => c.tone === 'watch') > b.cautions.findIndex((c) => c.title === 'Neige fraîche')); // danger first
  // A forecast that came back without its days adds nothing, and breaks nothing.
  assert.ok(brief({ activities: ['hiking'] }, { weather: { days: [], recentSnow: 0 }, date: summer }).kit.length > 0);
});

test('weather: the hours run from the one under way, in the point’s own time', () => {
  const meteo = {
    utc_offset_seconds: 3600,
    daily: {
      time: ['2026-12-16', '2026-12-17', '2026-12-18'],
      weather_code: [3, 3, 71],
      temperature_2m_max: [0, 0, -2],
      temperature_2m_min: [-5, -5, -8],
      wind_gusts_10m_max: [20, 20, 60],
      snowfall_sum: [0, 0, 6],
      rain_sum: [0, 0, 0],
      wind_speed_10m_max: [10, 10, 30],
      sunshine_duration: [3600, 7200, 1800],
    },
    hourly: {
      time: ['2026-12-18T10:00', '2026-12-18T11:00', '2026-12-18T12:00'],
      temperature_2m: [-6, -5, -4],
      weather_code: [71, 73, 3],
      wind_speed_10m: [20, 25, 30],
      wind_gusts_10m: [40, 45, 50],
      wind_direction_10m: [315, 320, 330],
      snowfall: [0.7, 1.4, 0],
      rain: [0, 0, 0],
      sunshine_duration: [0, 0, 1800],
      freezing_level_height: [1900, 1950, 2000],
    },
  };
  // 10:30 UTC is 11:30 in the point's zone: the 11:00 hour is under way.
  const w = weatherOf(meteo, Date.UTC(2026, 11, 18, 10, 30));
  assert.deepEqual(
    w.hours?.map((h) => [h.temp, h.snow, h.sun]),
    [
      [-5, 1.4, 0],
      [-4, 0, 30],
    ],
  );
  assert.equal(w.hours?.[0]?.at, Date.UTC(2026, 11, 18, 10));
  assert.equal(w.hours?.[0]?.sky, 'neige');
  assert.deepEqual([w.days[0]?.wind, w.days[0]?.sun], [30, 0.5]);
});

test('today’s bulletin: its problems are set against the steep parts of the line', () => {
  const steep: Terrain = {
    over30: 1200,
    over40: 0,
    aspects: ['SE'],
    touched: ['SE'],
    lo: 2100,
    hi: 2500,
    step: 20,
    steepest: 36,
    hours: 5,
    max: 2553,
    gain: 1250,
  };
  const danger = (level: number, aspects: string[], lowerBound: string): Danger => ({
    id: 'CH-1113',
    region: 'Emosson',
    level,
    bulletin: { avalancheProblems: [{ problemType: 'wind_slab', aspects, elevation: { lowerBound } }] },
  });
  const hit = dangerCaution(danger(3, ['E', 'SE', 'S'], '2200'), steep);
  assert.equal(hit.title, 'Risque d’avalanche aujourd’hui\u00a0: 3 Marqué');
  assert.equal(hit.tone, 'danger');
  assert.match(
    hit.text,
    /Bulletin pour Emosson\u00a0: Plaque à vent au-dessus de 2\s200 m en E SE S\..*sont là où le bulletin situe le danger.*pas une journée pour débuter/,
  );
  assert.match(
    dangerCaution(danger(2, ['N', 'NW'], '2200'), steep).text,
    /hors des orientations et altitudes qu’il cite/,
  ); // other aspects
  assert.match(dangerCaution(danger(2, ['SE'], '2600'), steep).text, /hors des orientations et altitudes qu’il cite/); // higher than the line
  assert.equal(dangerCaution(danger(2, ['SE'], 'treeline'), steep).tone, 'watch');
  // In the brief it takes the place of "read the bulletin"; a region with no snow or no rating keeps the reminder.
  const doc = { activities: ['skitouring'], ratings: { ski_rating: '2.3' }, elevation_max: 2553 };
  const known = titles(brief(doc, { terrain: steep, danger: danger(3, ['SE'], '2200'), date: winter }));
  assert.ok(
    known.includes('Risque d’avalanche aujourd’hui\u00a0: 3 Marqué') && !known.includes('Lis le bulletin d’avalanche'),
  );
  assert.ok(
    titles(
      brief(doc, { terrain: steep, danger: { id: 'x', region: 'x', level: 0, bulletin: null }, date: winter }),
    ).includes('Lis le bulletin d’avalanche'),
  );
});

test('a steep aspect too small to name still meets the bulletin that warns of it', () => {
  // 410 m on 34°: 330 m facing NE, 70 m facing N, 10 m facing E.
  const samples = Array.from({ length: 42 }, (_, k) => ({
    d: k * 10,
    part: 0,
    e: 2200 + k,
    slope: 34,
    aspect: k <= 33 ? 'NE' : k <= 40 ? 'N' : 'E',
    lng: 6.9,
    lat: 46,
  }));
  const t = terrainOf(samples, { steepest: 34, hours: 3, max: 2241, gain: 41 });
  assert.ok(t);
  assert.equal(t.over30, 410);
  assert.deepEqual(t.aspects, ['NE']);
  assert.deepEqual(t.touched, ['NE', 'N']);
  const slab: Danger = {
    id: 'FR-03',
    region: 'Mont-Blanc',
    level: 2,
    bulletin: {
      avalancheProblems: [{ problemType: 'wind_slab', aspects: ['N', 'NW'], elevation: { lowerBound: '2000' } }],
    },
  };
  const text = dangerCaution(slab, t).text;
  assert.match(text, /\(orientées NE, N, .*\) sont là où le bulletin situe le danger/);
  assert.doesNotMatch(text, /hors des orientations/);
});

test('recent outings: a route nobody reported on lately says so', () => {
  const route = (recent_outings: { date: string; condition: string }[]): Brief =>
    brief({ activities: ['skitouring'], kind: 'route', recent_outings }, { date: winter });
  assert.ok(titles(route([])).includes('Pas de sortie récente'));
  assert.match(
    route([{ date: '2025-03-08', condition: 'excellent' }]).cautions.find((c) => c.title === 'Pas de sortie récente')
      ?.text ?? '',
    /mars 2025/,
  );
  assert.ok(titles(route([{ date: '2026-01-12', condition: 'poor' }])).includes('Mauvaises conditions signalées'));
  assert.ok(
    !titles(route([{ date: '2026-01-12', condition: 'good' }])).some((t) => /sortie récente|signalées/i.test(t)),
  );
  assert.ok(
    !titles(brief({ activities: ['hiking'], kind: 'route', recent_outings: [] }, { date: summer })).includes(
      'Pas de sortie récente',
    ),
  ); // summer path
});

const graded = (rank: number | null, cautions: Caution[] = [], bulletin = false): Brief => ({
  family: 'alpine',
  level: { rank, label: 'Un peu d’expérience nécessaire', why: [], graded: true },
  cautions,
  kit: [],
  bulletin,
});

test('attention: the route sets the step, from 1 to 3', () => {
  assert.equal(attention(graded(0), graded(0), null).step, 1);
  assert.equal(attention(graded(1), graded(1), null).step, 2);
  assert.equal(attention(graded(2), graded(2), null).step, 3);
  assert.deepEqual(attention(graded(null), graded(null), null).why, ['Itinéraire non coté']);
});

test('attention: a danger the route always has is in its step already, one only today brings raises it', () => {
  const glacier: Caution = { title: 'Glacier', text: '', tone: 'danger' };
  const storm: Caution = { title: 'Orages', text: '', tone: 'danger' };
  const wind: Caution = { title: 'Vent', text: '', tone: 'watch' };
  const base = graded(1, [glacier]);
  assert.equal(attention(graded(1, [glacier]), base, null).step, 2);
  assert.equal(attention(graded(1, [glacier, wind]), base, null).step, 2); // a watch today: no step more
  const stormy = attention(graded(1, [glacier, storm]), base, null);
  assert.equal(stormy.step, 3);
  assert.deepEqual(stormy.why, ['Itinéraire : un peu d’expérience nécessaire', 'Orages']);
  assert.equal(attention(graded(0, [storm]), graded(0), null).step, 3); // an easy walk on a stormy day
  assert.equal(attention(graded(2, [storm]), graded(2), null).step, 4);
});

test('attention: an avalanche risk of 4 or more makes it 4 where the bulletin speaks to the route', () => {
  const risk = (level: number): Danger => ({ id: 'FR-03', region: 'Mont-Blanc', level, bulletin: null });
  assert.equal(attention(graded(0, [], true), graded(0, [], true), risk(4)).step, 4);
  assert.equal(attention(graded(0), graded(0), risk(4)).step, 1); // a summer walk the bulletin does not speak to
});
