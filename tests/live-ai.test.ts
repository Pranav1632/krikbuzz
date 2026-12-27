import { describe, expect, it } from 'vitest';
import type { LiveMatchDetail } from '@/server/services/liveService';
import { computeLiveAnalytics, oversToBalls } from '@/server/services/liveAiService';

function sampleLiveMatch(overrides: Partial<LiveMatchDetail> = {}): LiveMatchDetail {
  return {
    id: 'cb-99999',
    source: 'cricbuzz',
    sourceId: 99999,
    seriesId: 1,
    seriesName: 'Test T20 Series',
    matchDesc: '1st T20I',
    matchFormat: 'T20',
    matchType: 'International',
    state: 'In Progress',
    stateGroup: 'live',
    status: 'IND need 42 runs in 24 balls',
    startDate: null,
    endDate: null,
    venue: 'Wankhede Stadium, Mumbai',
    team1: { id: 1, name: 'India', shortName: 'IND' },
    team2: { id: 2, name: 'Australia', shortName: 'AUS' },
    scores: [
      { inningsId: 1, teamId: 2, teamName: 'Australia', shortName: 'AUS', runs: 185, wickets: 6, overs: 20, ballNbr: 120, isDeclared: false },
      { inningsId: 2, teamId: 1, teamName: 'India', shortName: 'IND', runs: 144, wickets: 3, overs: 16, ballNbr: 96, isDeclared: false },
    ],
    currentInningsId: 2,
    updatedAt: Date.now(),
    fetchedAt: Date.now(),
    header: {
      description: '1st T20I',
      format: 'T20',
      state: 'In Progress',
      status: 'IND need 42 runs in 24 balls',
      complete: false,
      seriesName: 'Test T20 Series',
      venue: 'Wankhede Stadium, Mumbai',
      toss: 'India opted to bowl',
      result: null,
    },
    miniscore: {
      inningsId: 2,
      batTeamId: 1,
      batTeamName: 'India',
      batTeamShortName: 'IND',
      runs: 144,
      wickets: 3,
      overs: '16.0',
      target: 186,
      maxOvers: 20,
      currentRunRate: 9.0,
      requiredRunRate: 10.5,
      runsNeeded: 42,
      ballsRemaining: 24,
      striker: { id: 10, name: 'Virat Kohli', runs: 58, balls: 36, fours: 6, sixes: 2, strikeRate: 161.1, outDesc: null, isStriker: true },
      nonStriker: { id: 11, name: 'Hardik Pandya', runs: 22, balls: 14, fours: 1, sixes: 2, strikeRate: 157.1, outDesc: null, isStriker: false },
      bowler: { id: 20, name: 'Pat Cummins', overs: '3.0', maidens: 0, runs: 29, wickets: 1, economy: 9.67 },
      lastWicket: 'Suryakumar Yadav 30(18)',
      recentOvsStats: '9 14 7 12',
      partnership: '48(24)',
    },
    commentary: [
      { key: 'ov-16', type: 'over-separator', inningsId: 2, over: 16, ball: null, ballMetric: null, text: '', timestamp: 4, isWicket: false, isBoundary: false, overRuns: 12, overSummary: '1 4 0 6 1 0' },
      { key: 'ov-15', type: 'over-separator', inningsId: 2, over: 15, ball: null, ballMetric: null, text: '', timestamp: 3, isWicket: false, isBoundary: false, overRuns: 7, overSummary: '1 1 W 2 2 1' },
      { key: 'ov-14', type: 'over-separator', inningsId: 2, over: 14, ball: null, ballMetric: null, text: '', timestamp: 2, isWicket: false, isBoundary: false, overRuns: 14, overSummary: '4 4 1 4 0 1' },
    ],
    scorecard: [
      {
        inningsId: 2,
        teamName: 'India',
        shortName: 'IND',
        runs: 144,
        wickets: 3,
        overs: '16.0',
        runRate: 9.0,
        extras: 6,
        extrasDetail: 'w 4, lb 2',
        batsmen: [
          { id: 10, name: 'Virat Kohli', runs: 58, balls: 36, fours: 6, sixes: 2, strikeRate: 161.1, outDesc: null, isStriker: true },
          { id: 11, name: 'Hardik Pandya', runs: 22, balls: 14, fours: 1, sixes: 2, strikeRate: 157.1, outDesc: null, isStriker: false },
        ],
        bowlers: [
          { id: 20, name: 'Pat Cummins', overs: '3.0', maidens: 0, runs: 29, wickets: 1, economy: 9.67 },
          { id: 21, name: 'Adam Zampa', overs: '4.0', maidens: 0, runs: 32, wickets: 2, economy: 8.0 },
        ],
        yetToBat: ['MS Dhoni'],
      },
    ],
    ...overrides,
  };
}

describe('liveAiService analytics', () => {
  it('converts cricket overs notation to legal balls accurately', () => {
    expect(oversToBalls('0.0')).toBe(0);
    expect(oversToBalls('4.3')).toBe(27);
    expect(oversToBalls('19.5')).toBe(119);
    expect(oversToBalls(20)).toBe(120);
  });

  it('computes bounded win probability, projection curve, over bars, and next-over picks summing to 100%', () => {
    const a = computeLiveAnalytics(sampleLiveMatch());
    expect(a.winProbability.team1Pct + a.winProbability.team2Pct).toBe(100);
    expect(a.winProbability.team1Pct).toBeGreaterThanOrEqual(5);
    expect(a.winProbability.team1Pct).toBeLessThanOrEqual(95);
    expect(a.projectedScore).not.toBeNull();
    expect(a.projectedScore!.low).toBeLessThanOrEqual(a.projectedScore!.mid);
    expect(a.projectedScore!.mid).toBeLessThanOrEqual(a.projectedScore!.high);
    expect(a.projection.length).toBeGreaterThan(10);
    expect(a.recentOvers).toHaveLength(3);
    expect(a.recentOvers[1].hasWicket).toBe(true);
    expect(a.nextOverPrediction.nextOver).toBe(17);
    const pctSum = a.nextOverPrediction.probabilities.reduce((sum, item) => sum + item.pct, 0);
    expect(pctSum).toBe(100);
    expect(a.topBatter?.name).toBe('Virat Kohli');
    expect(a.topBowler?.name).toBe('Adam Zampa');
  });

  it('resolves completed matches to 100/0 for the named winner', () => {
    const done = sampleLiveMatch({
      stateGroup: 'completed',
      state: 'Complete',
      status: 'India won by 5 wickets',
      header: {
        description: '1st T20I',
        format: 'T20',
        state: 'Complete',
        status: 'India won by 5 wickets',
        complete: true,
        seriesName: 'Test T20 Series',
        venue: 'Wankhede Stadium, Mumbai',
        toss: 'India opted to bowl',
        result: 'India won by 5 wickets',
      },
    });
    const a = computeLiveAnalytics(done);
    expect(a.winProbability.team1Pct).toBe(100);
    expect(a.winProbability.team2Pct).toBe(0);
    expect(a.nextOverPrediction.nextOver).toBeNull();
  });
});
