// Dev utility: hit the real upstream sources through the parsers and print a compact summary.
//   npx tsx scripts/probe-feeds.ts
import {
  fetchCricbuzzLive,
  fetchCricbuzzMatch,
  fetchCricbuzzNews,
  fetchEspnNews,
} from '../server/providers/cricbuzz';

async function main(): Promise<void> {
  const t0 = Date.now();
  const live = await fetchCricbuzzLive();
  console.log(`live: ${live.length} matches in ${Date.now() - t0} ms`);
  for (const m of live.slice(0, 6)) {
    console.log(
      `  ${m.id} [${m.stateGroup}] ${m.team1.shortName} v ${m.team2.shortName} · ${m.matchDesc} · ${m.state} · ${m.status} · scores=${m.scores
        .map((s) => `${s.shortName} ${s.runs}/${s.wickets} (${s.overs})`)
        .join(' | ')}`,
    );
  }

  const target = live.find((m) => m.stateGroup === 'live') ?? live[0];
  if (target) {
    const t1 = Date.now();
    const detail = await fetchCricbuzzMatch(target.sourceId);
    console.log(`\ndetail ${target.id} in ${Date.now() - t1} ms`);
    console.log('  header:', JSON.stringify(detail.header));
    console.log('  scores:', detail.scores.map((s) => `${s.shortName} ${s.runs}/${s.wickets} (${s.overs})`).join(' | '));
    const mini = detail.miniscore;
    console.log(
      '  mini:',
      mini
        ? JSON.stringify({
            inningsId: mini.inningsId,
            bat: mini.batTeamShortName,
            score: `${mini.runs}/${mini.wickets} (${mini.overs})`,
            target: mini.target,
            runsNeeded: mini.runsNeeded,
            crr: mini.currentRunRate,
            rrr: mini.requiredRunRate,
            striker: mini.striker && `${mini.striker.name} ${mini.striker.runs}(${mini.striker.balls})`,
            nonStriker: mini.nonStriker && `${mini.nonStriker.name} ${mini.nonStriker.runs}(${mini.nonStriker.balls})`,
            bowler: mini.bowler && `${mini.bowler.name} ${mini.bowler.overs}-${mini.bowler.maidens}-${mini.bowler.runs}-${mini.bowler.wickets}`,
            lastWicket: mini.lastWicket,
            recent: mini.recentOvsStats,
            partnership: mini.partnership,
          })
        : null,
    );
    console.log(`  commentary: ${detail.commentary.length} items; newest:`, detail.commentary.slice(0, 3).map((c) => `${c.type}@${c.ballMetric ?? c.over}: ${c.text.slice(0, 90)}`));
    console.log(`  scorecard: ${detail.scorecard.length} innings`);
    for (const inn of detail.scorecard) {
      console.log(
        `    ${inn.shortName} ${inn.runs}/${inn.wickets} (${inn.overs}) RR ${inn.runRate} extras=${inn.extrasDetail} · batsmen ${inn.batsmen.length} · bowlers ${inn.bowlers.length} · yetToBat ${inn.yetToBat.length} · top=${inn.batsmen[0]?.name} ${inn.batsmen[0]?.runs}(${inn.batsmen[0]?.balls}) · best bowl=${inn.bowlers[0]?.name} ${inn.bowlers[0]?.overs}-${inn.bowlers[0]?.runs}-${inn.bowlers[0]?.wickets}`,
      );
    }
  }

  const t2 = Date.now();
  const cbNews = await fetchCricbuzzNews();
  console.log(`\ncricbuzz news: ${cbNews.length} in ${Date.now() - t2} ms`);
  for (const n of cbNews.slice(0, 3)) {
    console.log(`  ${n.id} [${n.storyType}] ${n.publishedLabel} · ${n.title} · img=${n.imageUrl}`);
  }
  const t3 = Date.now();
  const espn = await fetchEspnNews();
  console.log(`\nespn news: ${espn.length} in ${Date.now() - t3} ms`);
  for (const n of espn.slice(0, 3)) {
    console.log(`  ${n.id} ${n.publishedAt} · ${n.title} · img=${n.imageUrl}`);
  }
}

main().catch((err) => {
  console.error('probe failed:', err);
  process.exitCode = 1;
});
