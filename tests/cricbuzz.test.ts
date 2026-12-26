import { describe, expect, it } from 'vitest';
import {
  decodeEntities,
  decodeFlight,
  extractAllFlightJson,
  extractFlightJson,
  htmlToText,
  parseCricbuzzNews,
  parseEspnRss,
  parseLiveMatches,
  parseMatchCentre,
  parseMatchDetail,
  parseScorecard,
  relativeLabelToIso,
  stateGroupOf,
} from '../server/providers/cricbuzz';

/** Wraps flight text chunks the same way Next.js App Router embeds them in a page. */
function flightHtml(...chunks: string[]): string {
  return chunks
    .map((chunk) => `<script>self.__next_f.push([1,${JSON.stringify(chunk)}])</script>`)
    .join('\n');
}

describe('flight decoding', () => {
  it('reassembles escaped chunks and ignores malformed ones', () => {
    const html = [
      '<script>self.__next_f.push([1,"0:{\\"hello\\":\\"wor"])</script>',
      '<script>self.__next_f.push([1,"ld\\"}1:{\\"n\\":1}"])</script>',
      '<script>self.__next_f.push([1,not-json])</script>',
    ].join('');
    expect(decodeFlight(html)).toBe('0:{"hello":"world"}1:{"n":1}');
  });

  it('extracts a keyed JSON object with nested braces and escaped quotes', () => {
    const flight =
      'prefix "matchHeader":{"matchId":7,"note":"brace } inside \\"string\\"","team1":{"id":1,"name":"India"},"list":[1,{"a":2}]} trailing "other":1';
    const parsed = extractFlightJson<{ matchId: number; team1: { name: string }; list: unknown[] }>(flight, 'matchHeader');
    expect(parsed?.matchId).toBe(7);
    expect(parsed?.team1.name).toBe('India');
    expect(parsed?.list).toHaveLength(2);
  });

  it('extracts every occurrence of a key (e.g. multiple matches arrays)', () => {
    const flight = '"matches":[{"a":1}] ... "matches":[{"a":2},{"a":3}]';
    const all = extractAllFlightJson(flight, 'matches');
    expect(all).toHaveLength(2);
    expect(all[1]).toEqual([{ a: 2 }, { a: 3 }]);
  });

  it('returns null / empty for missing or unparsable keys', () => {
    expect(extractFlightJson('"x":{broken', 'x')).toBeNull();
    expect(extractFlightJson('nothing here', 'x')).toBeNull();
    expect(extractAllFlightJson('', 'x')).toEqual([]);
  });

  it('decodes HTML entities and strips tags', () => {
    expect(decodeEntities('India &amp; Australia &#8211; &quot;Boxing Day&quot;')).toBe('India & Australia – "Boxing Day"');
    expect(htmlToText('<p>Rain <b>stops</b> play&nbsp;at MCG</p>')).toBe('Rain stops play at MCG');
  });
});

const LIVE_MATCH_LIST = `0:{"currentMatchesList":{"typeMatches":[{"matchType":"International","seriesMatches":[{"seriesAdWrapper":{"seriesId":101,"seriesName":"New Zealand tour of Australia","matches":[{"matchInfo":{"matchId":151239,"seriesId":101,"seriesName":"New Zealand tour of Australia","matchDesc":"3rd Test","matchFormat":"TEST","startDate":1766700000000,"state":"Stumps","status":"Day 2: Australia trail by 40 runs","team1":{"teamId":4,"teamName":"Australia","teamSName":"AUS"},"team2":{"teamId":13,"teamName":"New Zealand","teamSName":"NZ"},"venueInfo":{"id":87,"ground":"Melbourne Cricket Ground","city":"Melbourne"},"matchScoreDetails":{"inningsScoreList":[]}},"matchScore":{"team1Score":{"inngs1":{"inningsId":1,"runs":320,"wickets":8,"overs":96.0}},"team2Score":{"inngs1":{"inningsId":2,"runs":280,"wickets":10,"overs":88.4}}}},{"matchInfo":{"matchId":167520,"seriesId":102,"seriesName":"Big Bash League 2026","matchDesc":"12th Match","matchFormat":"T20","startDate":1766800000000,"state":"Toss","status":"Toss delayed due to rain","team1":{"teamId":10,"teamName":"Melbourne Stars","teamSName":"MLS"},"team2":{"teamId":11,"teamName":"Perth Scorchers","teamSName":"PRS"},"venueInfo":{"id":512,"ground":"Perth Stadium","city":"Perth"}},"matchScore":{}}]}}]}]}}`;

describe('parseLiveMatches', () => {
  it('normalises the embedded currentMatchesList (scores, state groups, ids)', () => {
    const now = 1_700_000_000_000;
    const matches = parseLiveMatches(flightHtml(LIVE_MATCH_LIST), now);
    expect(matches).toHaveLength(2);

    const aus = matches.find((m) => m.id === 'cb-151239');
    expect(aus).toBeDefined();
    expect(aus?.sourceId).toBe(151239);
    expect(aus?.stateGroup).toBe('break'); // "Stumps" is a play break, not live play
    // Real Cricbuzz live-list teams use teamId / teamName / teamSName.
    expect(aus?.team1).toMatchObject({ id: 4, name: 'Australia', shortName: 'AUS' });
    expect(aus?.team2).toMatchObject({ id: 13, name: 'New Zealand', shortName: 'NZ' });
    expect(aus?.venue).toBe('Melbourne Cricket Ground, Melbourne');
    expect(aus?.scores).toEqual([
      { inningsId: 1, teamId: 4, teamName: 'Australia', shortName: 'AUS', runs: 320, wickets: 8, overs: 96, ballNbr: null, isDeclared: false },
      { inningsId: 2, teamId: 13, teamName: 'New Zealand', shortName: 'NZ', runs: 280, wickets: 10, overs: 88.4, ballNbr: null, isDeclared: false },
    ]);
    expect(aus?.currentInningsId).toBe(2);
    expect(aus?.updatedAt).toBe(now);

    const bbl = matches.find((m) => m.id === 'cb-167520');
    expect(bbl?.stateGroup).toBe('upcoming'); // Toss = not started
    expect(bbl?.scores).toEqual([]);
    expect(bbl?.seriesName).toBe('Big Bash League 2026');
    expect(bbl?.matchFormat).toBe('T20');
    expect(bbl?.team2).toMatchObject({ id: 11, name: 'Perth Scorchers', shortName: 'PRS' });
    expect(bbl?.venue).toBe('Perth Stadium, Perth');
  });

  it('deduplicates matches repeated across flight widgets and survives junk', () => {
    const html = flightHtml(
      '0:{"currentMatchesList":{"typeMatches":[{"seriesMatches":[{"seriesAdWrapper":{"matches":[{"matchInfo":{"matchId":5,"state":"In Progress","status":"live","team1":{"name":"A","shortName":"A"},"team2":{"name":"B","shortName":"B"}},"matchScore":{}}]}}]}]}}',
      '1:{"matches":[{"matchInfo":{"matchId":5,"state":"In Progress","status":"live","team1":{"name":"A","shortName":"A"},"team2":{"name":"B","shortName":"B"}},"matchScore":{}}]}',
      '2:not json at all',
    );
    const matches = parseLiveMatches(html);
    expect(matches).toHaveLength(1);
    expect(matches[0].stateGroup).toBe('live');
  });

  it('returns [] for pages without flight data or match lists', () => {
    expect(parseLiveMatches('<html><body>blocked</body></html>')).toEqual([]);
    expect(parseLiveMatches(flightHtml('0:{"unrelated":true}'))).toEqual([]);
  });
});

describe('stateGroupOf', () => {
  it('maps Cricbuzz states to the four UI groups', () => {
    expect(stateGroupOf('In Progress')).toBe('live');
    expect(stateGroupOf('Live')).toBe('live');
    expect(stateGroupOf('Stumps')).toBe('break');
    expect(stateGroupOf('Lunch')).toBe('break');
    expect(stateGroupOf('Innings Break')).toBe('break');
    expect(stateGroupOf('Toss')).toBe('upcoming');
    expect(stateGroupOf('Preview')).toBe('upcoming');
    expect(stateGroupOf('Complete')).toBe('completed');
    expect(stateGroupOf('Abandoned')).toBe('completed');
  });
});

function matchCentreFlight(): string {
  return (
    '0:{"matchHeader":{"matchId":167511,"seriesId":900,"seriesName":"Big Bash League 2026","matchDescription":"12th Match","matchFormat":"T20","complete":false,"state":"In Progress","status":"Brisbane Heat need 61 runs in 34 balls","team1":{"id":10,"name":"Sydney Sixers","shortName":"SYS"},"team2":{"id":11,"name":"Brisbane Heat","shortName":"BRH"},"venueInfo":{"ground":"Sydney Cricket Ground","city":"Sydney","country":"Australia"},"tossResults":{"tossWinnerName":"Brisbane Heat","decision":"bowl"},"matchStartTimestamp":1766800000000}} ' +
    '"miniscore":{"inningsId":2,"batTeam":{"teamId":11,"teamName":"Brisbane Heat","teamShortName":"BRH","teamScore":108,"teamWkts":5},"overs":14.2,"target":169,"remRunsToWin":61,"currentRunRate":7.53,"requiredRunRate":10.76,"lastWicket":"Max Bryant c Philippe b Abbott 34 (22b)","recentOvsStats":"1 1 W 4 0 2","batsmanStriker":{"id":101,"name":"Chris Lynn","runs":42,"balls":28,"fours":4,"sixes":2,"strikeRate":150},"batsmanNonStriker":{"id":102,"name":"Jimmy Peirson","runs":18,"balls":14,"fours":1,"sixes":0,"strikeRate":128.57},"bowlerStriker":{"id":201,"name":"Sean Abbott","overs":"3.2","maidens":0,"runs":24,"wickets":2,"economy":7.2},"partnerShip":{"runs":22,"balls":14},"matchScoreDetails":{"inningsScoreList":[{"inningsId":1,"batTeamName":"Sydney Sixers","score":168,"wickets":8,"overs":20,"ballNbr":120},{"inningsId":2,"batTeamName":"Brisbane Heat","score":108,"wickets":5,"overs":14.2,"ballNbr":86}]}} ' +
    '"commentaryPageData":{"matchCommentary":{"1001":{"commType":"commentary","commText":"FOUR! Chris Lynn cuts it past point.","inningsId":2,"ballMetric":"14.2","timestamp":1001},"1002":{"commType":"commentary","commText":"OUT! Caught at long-on, big wicket for the Sixers.","inningsId":2,"ballMetric":"14.1","timestamp":1002},"1003":{"commType":"over-separator","overSeparator":{"overNumber":14,"overSummary":"14th over: 9 runs, 1 wicket","overRuns":9},"inningsId":2,"timestamp":1003},"1004":{"commType":"commentary","commText":"1 run, tucked to square leg.","inningsId":2,"ballMetric":"13.6","timestamp":1004}}},"venueInfo":{"ground":"Sydney Cricket Ground"}}'
  );
}

describe('parseMatchCentre / parseMatchDetail', () => {
  it('parses header, miniscore, innings scores and newest-first commentary', () => {
    const now = 1_700_000_000_000;
    const detail = parseMatchCentre(flightHtml(matchCentreFlight()), now);
    expect(detail).not.toBeNull();
    if (!detail) return;

    expect(detail.id).toBe('cb-167511');
    expect(detail.stateGroup).toBe('live');
    expect(detail.venue).toBe('Sydney Cricket Ground, Sydney');
    expect(detail.header.description).toBe('12th Match');
    expect(detail.header.toss).toBe('bowl — Brisbane Heat');
    expect(detail.header.complete).toBe(false);

    expect(detail.scores).toHaveLength(2);
    expect(detail.scores[0]).toMatchObject({ inningsId: 1, teamName: 'Sydney Sixers', runs: 168, wickets: 8, overs: 20 });
    expect(detail.scores[1]).toMatchObject({ inningsId: 2, teamName: 'Brisbane Heat', shortName: 'BRH', runs: 108, wickets: 5, overs: 14.2 });

    const mini = detail.miniscore;
    expect(mini).not.toBeNull();
    expect(mini).toMatchObject({
      inningsId: 2,
      batTeamName: 'Brisbane Heat',
      batTeamShortName: 'BRH',
      runs: 108,
      wickets: 5,
      overs: '14.2',
      target: 169,
      runsNeeded: 61,
      ballsRemaining: 34,
      maxOvers: 20,
      currentRunRate: 7.53,
      requiredRunRate: 10.76,
      lastWicket: 'Max Bryant c Philippe b Abbott 34 (22b)',
      recentOvsStats: '1 1 W 4 0 2',
      partnership: '22 (14b)',
    });
    expect(mini?.striker).toMatchObject({ name: 'Chris Lynn', runs: 42, balls: 28, fours: 4, sixes: 2, isStriker: true });
    expect(mini?.nonStriker).toMatchObject({ name: 'Jimmy Peirson', runs: 18, isStriker: false });
    expect(mini?.bowler).toMatchObject({ name: 'Sean Abbott', overs: '3.2', runs: 24, wickets: 2, economy: 7.2 });
    expect(detail.currentInningsId).toBe(2);
    expect(detail.fetchedAt).toBe(now);

    expect(detail.commentary.map((c) => c.timestamp)).toEqual([1004, 1003, 1002, 1001]);
    const boundary = detail.commentary.find((c) => c.timestamp === 1001);
    expect(boundary).toMatchObject({ type: 'commentary', over: 14, ball: 2, ballMetric: '14.2', isWicket: false, isBoundary: true });
    const wicket = detail.commentary.find((c) => c.timestamp === 1002);
    expect(wicket).toMatchObject({ isWicket: true, over: 14, ball: 1 });
    const separator = detail.commentary.find((c) => c.type === 'over-separator');
    expect(separator).toMatchObject({ over: 14, overRuns: 9, overSummary: '14th over: 9 runs, 1 wicket' });
  });

  it('does not invent a chase target in the first innings when target is null and remRunsToWin is 0', () => {
    const firstInnings = matchCentreFlight()
      .replace('"inningsId":2,"batTeam"', '"inningsId":1,"batTeam"')
      .replace('"target":169,"remRunsToWin":61', '"target":null,"remRunsToWin":0');
    const detail = parseMatchCentre(flightHtml(firstInnings), 1_700_000_000_000);
    expect(detail).not.toBeNull();
    expect(detail?.miniscore?.target).toBeNull();
    expect(detail?.miniscore?.runsNeeded).toBeNull();
    expect(detail?.miniscore?.requiredRunRate).toBeNull();
  });

  it('returns null when the page has no matchHeader', () => {
    expect(parseMatchCentre(flightHtml('0:{"somethingElse":{}}'))).toBeNull();
    expect(parseMatchCentre('<html></html>')).toBeNull();
  });

  it('merges the scorecard page into the match detail', () => {
    const scorecardCard = scorecardFlight();
    const detail = parseMatchDetail(flightHtml(matchCentreFlight()), flightHtml(scorecardCard));
    expect(detail?.scorecard).toHaveLength(2);
    expect(detail?.scorecard[1].batsmen).toHaveLength(2);
    // A failed scorecard fetch must not lose the scores page data.
    const withoutCard = parseMatchDetail(flightHtml(matchCentreFlight()), null);
    expect(withoutCard?.scorecard).toEqual([]);
    expect(withoutCard?.miniscore?.batTeamShortName).toBe('BRH');
  });
});

function scorecardFlight(): string {
  const innings = (id: number, team: string, short: string, runs: number, wkts: number, overs: number, bats: Array<Record<string, unknown>>, bowls: Array<Record<string, unknown>>) => ({
    matchId: 167511,
    inningsId: id,
    batTeamDetails: {
      batTeamId: id === 1 ? 10 : 11,
      batTeamName: team,
      batTeamShortName: short,
      batsmenData: Object.fromEntries(
        bats.map((b, i) => [`bat${i + 1}`, b]),
      ),
    },
    bowlTeamDetails: {
      bowlTeamId: id === 1 ? 11 : 10,
      bowlTeamName: id === 1 ? 'Brisbane Heat' : 'Sydney Sixers',
      bowlTeamShortName: id === 1 ? 'BRH' : 'SYS',
      bowlersData: Object.fromEntries(bowls.map((b, i) => [`bowl${i + 1}`, b])),
    },
    scoreDetails: { runs, wickets: wkts, overs, runRate: 8.4 },
    extrasData: { byes: 1, legByes: 2, wides: 5, noBalls: 1, penalty: 0, total: 9 },
  });
  const card = [
    innings(
      1,
      'Sydney Sixers',
      'SYS',
      168,
      8,
      20,
      [
        { batId: 1, batName: 'Josh Philippe', runs: 54, balls: 38, fours: 5, sixes: 2, strikeRate: 142.1, outDesc: 'c Peirson b Bartlett' },
        { batId: 2, batName: 'Daniel Hughes', runs: 31, balls: 24, fours: 3, sixes: 0, strikeRate: 129.2, outDesc: 'b Swepson' },
        { batId: 3, batName: 'Ben Dwarshuis', runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, outDesc: '' },
      ],
      [
        { bowlerId: 20, bowlName: 'Xavier Bartlett', overs: 4, maidens: 0, runs: 32, wickets: 2, economy: 8, wides: 1, no_balls: 0 },
        { bowlerId: 21, bowlName: 'Mitchell Swepson', overs: 4, maidens: 1, runs: 22, wickets: 3, economy: 5.5, wides: 0, no_balls: 0 },
      ],
    ),
    innings(
      2,
      'Brisbane Heat',
      'BRH',
      108,
      5,
      14.2,
      [
        { batId: 11, batName: 'Chris Lynn', runs: 42, balls: 28, fours: 4, sixes: 2, strikeRate: 150, outDesc: '' },
        { batId: 12, batName: 'Max Bryant', runs: 34, balls: 22, fours: 3, sixes: 2, strikeRate: 154.5, outDesc: 'c Philippe b Abbott' },
        { batId: 13, batName: 'Matt Renshaw', runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, outDesc: '' },
      ],
      [
        { bowlerId: 30, bowlName: 'Sean Abbott', overs: 3.2, maidens: 0, runs: 24, wickets: 2, economy: 7.2, wides: 2, no_balls: 0 },
      ],
    ),
  ];
  return `0:{"scoreCard":${JSON.stringify(card)}}`;
}

describe('parseScorecard', () => {
  it('parses batting/bowling tables, extras and yet-to-bat batters', () => {
    const card = parseScorecard(flightHtml(scorecardFlight()));
    expect(card).toHaveLength(2);

    const first = card[0];
    expect(first).toMatchObject({
      inningsId: 1,
      teamName: 'Sydney Sixers',
      shortName: 'SYS',
      runs: 168,
      wickets: 8,
      overs: '20',
      runRate: 8.4,
      extras: 9,
      extrasDetail: 'b 1, lb 2, w 5, nb 1 (9)',
      yetToBat: ['Ben Dwarshuis'],
    });
    expect(first.batsmen).toHaveLength(2);
    expect(first.batsmen[0]).toMatchObject({ name: 'Josh Philippe', runs: 54, balls: 38, fours: 5, sixes: 2, outDesc: 'c Peirson b Bartlett' });
    expect(first.bowlers[0]).toMatchObject({ name: 'Xavier Bartlett', overs: '4', maidens: 0, runs: 32, wickets: 2, economy: 8 });
    expect(first.bowlers[1]).toMatchObject({ name: 'Mitchell Swepson', wickets: 3, economy: 5.5 });

    const second = card[1];
    expect(second).toMatchObject({ inningsId: 2, teamName: 'Brisbane Heat', shortName: 'BRH', overs: '14.2' });
    expect(second.batsmen.map((b) => b.name)).toEqual(['Chris Lynn', 'Max Bryant']);
    expect(second.yetToBat).toEqual(['Matt Renshaw']);
  });

  it('returns [] when no scorecard array is present', () => {
    expect(parseScorecard(flightHtml('0:{"scoreCard":[{"foo":1}]}'))).toEqual([]);
    expect(parseScorecard('nope')).toEqual([]);
  });
});

describe('news parsers', () => {
  const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);

  it('parses relative Cricbuzz timestamps', () => {
    expect(relativeLabelToIso('3h ago', NOW)).toBe('2026-12-26T09:00:00.000Z');
    expect(relativeLabelToIso('45m ago', NOW)).toBe('2026-12-26T11:15:00.000Z');
    expect(relativeLabelToIso('2d ago', NOW)).toBe('2026-12-24T12:00:00.000Z');
    expect(relativeLabelToIso('just now', NOW)).toBe('2026-12-26T12:00:00.000Z');
    expect(relativeLabelToIso('2026-12-25T06:30:00.000Z', NOW)).toBe('2026-12-25T06:30:00.000Z');
    expect(relativeLabelToIso('sometime soon', NOW)).toBeNull();
  });

  it('parses newsCardsData from multiple chunks, dedupes and builds absolute URLs + images', () => {
    const chunkA =
      '0:{"newsCardsData":[{"id":141433,"imageDetails":{"imageId":"1200062","alt":"australia-stumble-on-rain-marred-opening-day-at-mcg"},"context":"New Zealand tour of Australia, 2026-27","headline":"Australia stumble on rain-marred opening day at MCG","intro":"Rain washed out the final session in Melbourne.","publishedTime":"3h ago","storyType":"Reports"}]}';
    const chunkB =
      '1:{"newsCardsData":[{"id":141433,"headline":"Duplicate should be skipped"},{"id":141434,"imageDetails":{"imageId":"1200032","alt":""},"context":"IPL 2027","headline":"Chennai retain their core","intro":"","publishedTime":"45m ago","storyType":"Previews"}]}';
    const items = parseCricbuzzNews(flightHtml(chunkA, chunkB), NOW);
    expect(items).toHaveLength(2);

    expect(items[0]).toMatchObject({
      id: 'cricbuzz:141433',
      source: 'cricbuzz',
      sourceLabel: 'Cricbuzz',
      title: 'Australia stumble on rain-marred opening day at MCG',
      url: 'https://www.cricbuzz.com/cricket-news/141433/australia-stumble-on-rain-marred-opening-day-at-mcg',
      imageUrl: 'https://static.cricbuzz.com/a/img/v1/i1/c1200062/australia-stumble-on-rain-marred-opening-day-at-mcg.jpg?d=high&p=thumb',
      excerpt: 'Rain washed out the final session in Melbourne.',
      context: 'New Zealand tour of Australia, 2026-27',
      storyType: 'Reports',
      publishedLabel: '3h ago',
      publishedAt: '2026-12-26T09:00:00.000Z',
    });

    // No alt text: slug is derived from the headline and the relative time is converted too.
    expect(items[1].imageUrl).toBe(
      'https://static.cricbuzz.com/a/img/v1/i1/c1200032/chennai-retain-their-core.jpg?d=high&p=thumb',
    );
    expect(items[1].publishedAt).toBe('2026-12-26T11:15:00.000Z');
    expect(items[1].excerpt).toBe('');
  });

  it('parses the ESPNcricinfo RSS fallback feed (CDATA, cover image, pubDate)', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><title>ESPNcricinfo</title>
        <item>
          <title><![CDATA[India seal series with clinical chase]]></title>
          <description><![CDATA[<p>Virat Kohli made an unbeaten 82 in Mumbai.</p>]]></description>
          <link>https://www.espncricinfo.com/story/india-seal-series-1512345</link>
          <pubDate>Sat, 26 Dec 2026 08:30:00 GMT</pubDate>
          <coverImages><![CDATA[https://img1.hscicdn.com/image/upload/f_auto,t_ds_square_w_320/lsci/db/PICTURES/CMS/390000/390123.jpg]]></coverImages>
        </item>
        <item>
          <title>No link item is skipped</title>
          <description>ignored</description>
        </item>
        <item>
          <title><![CDATA[WPL auction: five uncapped players to watch]]></title>
          <description><![CDATA[<p>Scouts pick the next batch of stars.</p>]]></description>
          <url>https://www.espncricinfo.com/story/wpl-auction-five-uncapped-players-1512346?at=1</url>
          <pubDate>not a date</pubDate>
        </item>
      </channel></rss>`;
    const items = parseEspnRss(xml);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: 'espn:1512345',
      source: 'espncricinfo',
      sourceLabel: 'ESPNcricinfo',
      title: 'India seal series with clinical chase',
      excerpt: 'Virat Kohli made an unbeaten 82 in Mumbai.',
      url: 'https://www.espncricinfo.com/story/india-seal-series-1512345',
      imageUrl: 'https://img1.hscicdn.com/image/upload/f_auto,t_ds_square_w_320/lsci/db/PICTURES/CMS/390000/390123.jpg',
      context: null,
      storyType: null,
      publishedAt: '2026-12-26T08:30:00.000Z',
      publishedLabel: null,
    });
    expect(items[1]).toMatchObject({
      id: 'espn:1512346',
      url: 'https://www.espncricinfo.com/story/wpl-auction-five-uncapped-players-1512346',
      publishedAt: null,
    });
  });

  it('returns [] for empty / non-news HTML', () => {
    expect(parseCricbuzzNews('<html></html>', NOW)).toEqual([]);
    expect(parseEspnRss('<rss><channel></channel></rss>')).toEqual([]);
  });
});
