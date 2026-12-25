import type { InningsFacts } from '../domain/cricket';

/** Deterministic, fully grounded innings summary + exactly 3 highlights from facts only. */
export function fallbackSummary(facts: InningsFacts): { summary: string; highlights: string[] } {
  const line: string[] = [];
  if (facts.innings === 1) {
    line.push(
      `${facts.battingTeam} posted ${facts.runs}/${facts.wickets} in ${facts.overs} overs at ${facts.runRate} an over.`,
    );
  } else {
    line.push(
      `${facts.battingTeam} made ${facts.runs}/${facts.wickets} in ${facts.overs} overs chasing ${facts.target}.`,
    );
    if (facts.resultText) line.push(`${facts.resultText}.`);
  }
  if (facts.topBatter) {
    line.push(
      `${facts.topBatter.name} top-scored with ${facts.topBatter.runs} off ${facts.topBatter.balls} balls.`,
    );
  }
  let summary = line.join(' ').trim();
  if (summary.length > 380) summary = `${summary.slice(0, 377)}...`;

  const candidates: Array<string | null> = [];
  if (facts.topBatter) {
    candidates.push(
      `Top score: ${facts.topBatter.name} ${facts.topBatter.runs} (${facts.topBatter.balls} balls, ${facts.topBatter.fours} fours, ${facts.topBatter.sixes} sixes)`,
    );
  }
  if (facts.topBowler) {
    candidates.push(
      `Best bowling: ${facts.topBowler.name} ${facts.topBowler.wickets}/${facts.topBowler.runs}`,
    );
  }
  if (facts.resultText) candidates.push(facts.resultText);
  candidates.push(`Boundaries: ${facts.fours} fours and ${facts.sixes} sixes, ${facts.extras} extras`);
  candidates.push(`Total: ${facts.runs}/${facts.wickets} in ${facts.overs} overs`);

  const highlights = candidates.filter((item): item is string => Boolean(item)).slice(0, 3);
  while (highlights.length < 3) {
    highlights.push(`Dot balls bowled: ${facts.dots}`);
  }
  return { summary, highlights };
}
