// Builds the GitHub stats card on the profile README, in dark and light themes, into dist/.
// The workflow runs this with its built-in GITHUB_TOKEN, so there is nothing to set up.

import { mkdir, writeFile } from 'node:fs/promises';

const LOGIN = process.env.GITHUB_REPOSITORY_OWNER || 'Keerthana24bp';
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
const OUTPUT_DIR = new URL('../dist/', import.meta.url);
const TODAY = new Date().toISOString().slice(0, 10);
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif";

const THEMES = {
  dark: {
    card: '#161b22',
    border: '#30363d',
    title: '#2dd4bf',
    text: '#e6edf3',
    subtle: '#9198a1',
    muted: '#6e7681',
    accentStart: '#2dd4bf',
    accentEnd: '#f472b6',
    fire: '#ff9a5c',
  },
  light: {
    card: '#ffffff',
    border: '#d1d9e0',
    title: '#0f766e',
    text: '#1f2328',
    subtle: '#59636e',
    muted: '#818b98',
    accentStart: '#0f766e',
    accentEnd: '#be185d',
    fire: '#d1581a',
  },
};

// GitHub API

const request = async (url, options = {}) => {
  const response = await fetch(url, {
    ...options,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${TOKEN}`,
      'user-agent': 'profile-stats',
      ...options.headers,
    },
  });
  if (!response.ok) throw new Error(`GitHub API returned ${response.status} for ${url}`);
  return response.json();
};

const graphql = async (query, variables = {}) => {
  const { data, errors } = await request('https://api.github.com/graphql', {
    method: 'POST',
    body: JSON.stringify({ query, variables }),
  });
  if (errors) throw new Error(errors.map(({ message }) => message).join('; '));
  return data;
};

const CALENDAR_QUERY = `query($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar { weeks { contributionDays { date contributionCount } } }
    }
  }
}`;

const fetchContributionCounts = async () => {
  const { user } = await graphql(
    'query($login: String!) { user(login: $login) { contributionsCollection { contributionYears } } }',
    { login: LOGIN },
  );
  const now = new Date();
  const counts = new Map();
  for (const year of user.contributionsCollection.contributionYears) {
    const yearEnd = new Date(Date.UTC(year, 11, 31, 23, 59, 59));
    const { user: yearly } = await graphql(CALENDAR_QUERY, {
      login: LOGIN,
      from: new Date(Date.UTC(year, 0, 1)).toISOString(),
      to: (yearEnd < now ? yearEnd : now).toISOString(),
    });
    for (const week of yearly.contributionsCollection.contributionCalendar.weeks) {
      for (const { date, contributionCount } of week.contributionDays) counts.set(date, contributionCount);
    }
  }
  return counts;
};

const fetchPublicRepositoryCount = async () => {
  const { user } = await graphql(
    'query($login: String!) { user(login: $login) { repositories(ownerAffiliations: OWNER, privacy: PUBLIC) { totalCount } } }',
    { login: LOGIN },
  );
  return user.repositories.totalCount;
};

// Contribution streaks

const addDays = (date, amount) => {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + amount);
  return next.toISOString().slice(0, 10);
};

const toDailySeries = (counts) => {
  const dates = [...counts.keys()].sort();
  const days = [];
  for (let date = dates[0]; dates.length > 0 && date <= dates.at(-1); date = addDays(date, 1)) {
    days.push({ date, count: counts.get(date) ?? 0 });
  }
  return days;
};

const findCurrentStreak = (days) => {
  let end = days.length - 1;
  // An empty square for today does not end the streak until the day is over.
  while (end >= 0 && days[end].count === 0 && days[end].date >= TODAY) end -= 1;
  let start = end;
  while (start >= 0 && days[start].count > 0) start -= 1;
  const length = end - start;
  return length > 0 ? { start: days[start + 1].date, end: days[end].date, length } : { length: 0 };
};

const sumCounts = (days) => days.reduce((sum, { count }) => sum + count, 0);

const findBestMonth = (days) => {
  const months = new Map();
  for (const { date, count } of days) months.set(date.slice(0, 7), (months.get(date.slice(0, 7)) ?? 0) + count);
  return Math.max(0, ...months.values());
};

const summarizeContributions = (days) => {
  let longest = { length: 0 };
  let run = { length: 0 };
  for (const { date, count } of days) {
    run = count > 0 ? { start: run.start ?? date, end: date, length: run.length + 1 } : { length: 0 };
    if (run.length > longest.length) longest = run;
  }
  const activeDays = days.filter(({ count }) => count > 0);
  return {
    total: sumCounts(days),
    activeDays: activeDays.length,
    thisYear: sumCounts(days.filter(({ date }) => date.startsWith(TODAY.slice(0, 4)))),
    bestMonth: findBestMonth(days),
    busiestDay: Math.max(0, ...days.map(({ count }) => count)),
    firstDay: activeDays[0]?.date,
    current: findCurrentStreak(days),
    longest,
  };
};

// Rendering

const escapeXml = (value) =>
  String(value).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const formatNumber = (value) => new Intl.NumberFormat('en-US').format(value);

const formatDate = (date, withYear) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: withYear ? 'numeric' : undefined,
    timeZone: 'UTC',
  });

const formatRange = ({ start, end }) => {
  if (!start) return 'No active streak';
  const thisYear = TODAY.slice(0, 4);
  const withYear = !start.startsWith(thisYear) || !end.startsWith(thisYear);
  const from = formatDate(start, withYear);
  return start === end ? from : `${from} – ${formatDate(end, withYear)}`;
};

const text = (x, y, content, { size = 14, weight = 400, fill, anchor = 'start' }) =>
  `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeXml(content)}</text>`;

const panel = (x, width, height, theme) =>
  `<rect x="${x + 0.5}" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="${theme.card}" stroke="${theme.border}"/>`;

const svgDocument = ({ width, height, title, defs = '', body }) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title">
<title id="title">${escapeXml(title)}</title>
<style>text { font-family: ${FONT}; }</style>
<defs>${defs}</defs>
${body.join('\n')}
</svg>
`;

const ICONS = {
  trend: '<path d="M2 12.5 6 8l3 2.5L14 4.5M10.5 4.5H14V8"/>',
  merged: '<circle cx="8" cy="8" r="6.25"/><path d="m5.25 8.25 1.9 1.9 3.6-3.9"/>',
  calendar: '<rect x="2" y="3" width="12" height="11" rx="1.75"/><path d="M2 6.75h12M5.25 1.5v3M10.75 1.5v3"/>',
  repository: '<path d="M3 13V3a1.5 1.5 0 0 1 1.5-1.5H13v10H4.5A1.5 1.5 0 0 0 3 13a1.5 1.5 0 0 0 1.5 1.5H13"/>',
};
const FLAME =
  'M8 15c-3 0-5-2.1-5-4.9 0-2.4 1.6-3.9 2.7-5.3.2 1.2.8 2 1.6 2.4C7.1 4.6 7.9 2.6 9.6 1c.2 2.3 1.4 3.4 2.4 4.7.8 1.1 1.3 2.2 1.3 3.9C13.3 12.8 11 15 8 15Z';

const icon = (name, x, y, color) =>
  `<g transform="translate(${x} ${y})" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</g>`;

const STATS_HEIGHT = 210;
const PANEL_WIDTH = 485;
const STREAK_X = 495;

const renderStatsCard = ({ repositories, summary }, theme) => {
  const total = formatNumber(summary.total);
  const rows = [
    ['calendar', 'This year', formatNumber(summary.thisYear)],
    ['trend', 'Best month', formatNumber(summary.bestMonth)],
    ['merged', 'Busiest day', formatNumber(summary.busiestDay)],
    ['repository', 'Public repositories', formatNumber(repositories)],
  ];
  const columns = [
    {
      x: 81,
      value: summary.activeDays,
      label: 'Active Days',
      range: summary.firstDay ? `Since ${formatDate(summary.firstDay, true)}` : 'No contributions yet',
    },
    { x: 243, value: summary.current.length, label: 'Current Streak', range: formatRange(summary.current), highlight: true },
    { x: 404, value: summary.longest.length, label: 'Longest Streak', range: formatRange(summary.longest) },
  ];

  const statsPanel = [
    panel(0, PANEL_WIDTH, STATS_HEIGHT, theme),
    text(24, 38, 'GitHub Stats', { size: 18, weight: 600, fill: theme.title }),
    ...rows.flatMap(([name, label, value], index) => {
      const y = 78 + index * 30;
      return [
        icon(name, 24, y - 12.5, theme.title),
        text(50, y, label, { size: 14, weight: 500, fill: theme.text }),
        text(282, y, value, { size: 14, weight: 700, fill: theme.text, anchor: 'end' }),
      ];
    }),
    `<circle cx="392" cy="104" r="56" fill="none" stroke="url(#ring)" stroke-width="8"/>`,
    text(392, 108, total, { size: 26, weight: 700, fill: theme.text, anchor: 'middle' }),
    text(392, 128, 'contributions', { size: 12, weight: 500, fill: theme.subtle, anchor: 'middle' }),
    text(24, 192, `All years · Updated ${formatDate(TODAY, true)}`, { size: 11, fill: theme.muted }),
  ];

  const streakPanel = [
    panel(STREAK_X, PANEL_WIDTH, STATS_HEIGHT, theme),
    `<g transform="translate(${STREAK_X} 0)">`,
    text(24, 38, 'Contribution Streak', { size: 18, weight: 600, fill: theme.title }),
    `<path d="M162 62V190M323 62V190" stroke="${theme.border}"/>`,
    `<circle cx="243" cy="104" r="36" fill="none" stroke="${theme.fire}" stroke-width="5"/>`,
    `<circle cx="243" cy="68" r="12" fill="${theme.card}"/>`,
    `<path transform="translate(235 60)" d="${FLAME}" fill="${theme.fire}"/>`,
    ...columns.flatMap(({ x, value, label, range, highlight }) => [
      text(x, 114, formatNumber(value), { size: 28, weight: 700, fill: theme.text, anchor: 'middle' }),
      text(x, 164, label, { size: 13, weight: highlight ? 700 : 600, fill: highlight ? theme.fire : theme.subtle, anchor: 'middle' }),
      text(x, 184, range, { size: 11.5, fill: theme.muted, anchor: 'middle' }),
    ]),
    '</g>',
  ];

  return svgDocument({
    width: STREAK_X + PANEL_WIDTH,
    height: STATS_HEIGHT,
    title:
      `GitHub stats: ${total} contributions, ${rows.map(([, label, value]) => `${label.toLowerCase()} ${value}`).join(', ')}. ` +
      `${formatNumber(summary.activeDays)} active days, current streak ${summary.current.length} days, longest streak ${summary.longest.length} days.`,
    defs: `<linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${theme.accentStart}"/><stop offset="1" stop-color="${theme.accentEnd}"/></linearGradient>`,
    body: [...statsPanel, ...streakPanel],
  });
};

if (!TOKEN) throw new Error('Set GH_TOKEN (locally) or GITHUB_TOKEN (in Actions).');

const [counts, repositories] = await Promise.all([fetchContributionCounts(), fetchPublicRepositoryCount()]);
const stats = { repositories, summary: summarizeContributions(toDailySeries(counts)) };
await mkdir(OUTPUT_DIR, { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) {
  await writeFile(new URL(`stats-${name}.svg`, OUTPUT_DIR), renderStatsCard(stats, theme));
}
console.log(JSON.stringify(stats));
