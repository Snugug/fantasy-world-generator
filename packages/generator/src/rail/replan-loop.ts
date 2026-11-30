import { drawnIdleRailStretches, drawnStopShortEnds } from '../rail-drawn-journeys.js';
import { buildRailEconomy } from '../rail-economics.js';
import { stepsTooSteepAsDrawn, stepsTunnelledOverCap } from './drawn-steps.js';
import type { GenerateRailArgs } from './generate-args.js';
import type { ReplanChecks } from './replan-checks.js';
import type { ReplanMainLines } from './replan-main-lines.js';
import type { ReplanState } from './replan-state.js';
import { railPlanReports } from './report.js';
import { MAX_GRADE_REPLANS, MAX_HOME_REPLANS, RAIL_PLAN_RULES } from './rules.js';

/** Plans, reads the drawn track, bars what broke a rule and plans again, until nothing is barred or the rounds run out. */
export function replanLoop(args: GenerateRailArgs, statePart: ReplanState, checksPart: ReplanChecks, mainLinesPart: ReplanMainLines) {
  const { baseRoutes, existingPinnedRailRoutes, orderedSettlements, simulatePostRailBase, state, tech } = args;
  const {
    bar, barred, barredLog, crowdRounds, crowdingLines, drawn, exempt, idleRounds, lateBanned, mainDetourRounds, memo, movedRounds,
    noHomeSeats, pairProfiles, passedBeside, plan, runOnFirst, runOnRounds, seatHomeRounds, seatRounds, seatsFirst, served, spurSteps,
    stepsOf,
  } = statePart;
  const { crowdingLine, homeLinesFarRound, movedBranchesBad, seatsPassedOverIn } = checksPart;
  const { badMainLine } = mainLinesPart;
  const out = { now: plan() };
  const seat = new Set(orderedSettlements.filter((x) => x.administrativeTier === 'capital' || x.administrativeTier === 'provincial').map((x) => x.id));
  for (let round = 0; round < MAX_GRADE_REPLANS + 5 * MAX_HOME_REPLANS; round++) {
    for (const { end, he } of spurSteps.now) (stepsOf.get(end) ?? stepsOf.set(end, []).get(end)!).push(he);
    const fresh = [...stepsTooSteepAsDrawn(state, out.now), ...stepsTunnelledOverCap(state, out.now, tech, barred, pairProfiles), ...spurSteps.now.map((x) => x.he)].filter((he) => !barred.has(he));
    if (fresh.length > 0) {
      for (const he of fresh) bar(he, true);
    } else {
      // A home line that makes a journey far round on the drawn track (a loop a train runs round
      // without reversing, where the plan's reading of station sides saw none) is not laid.
      const homeBad = homeLinesFarRound(out.now);
      const exhaustedBad = homeBad.filter((b) => !b.join && (seatHomeRounds.get(b.seat) ?? 0) >= MAX_HOME_REPLANS && !noHomeSeats.has(b.seat));
      if (exhaustedBad.length > 0) {
        // Out of rounds for these seats: they get no home/late line, and the network is planned again.
        for (const b of exhaustedBad) {
          barredLog.push({ what: 'seat gets no line (out of rounds)', ids: [b.seat, ...b.stations], check: 'home line far round on the drawn network', faults: b.faults });
          noHomeSeats.add(b.seat);
        }
        out.now = plan();
        continue;
      }
      const retryBad = homeBad.filter((b) => (seatHomeRounds.get(b.seat) ?? 0) < MAX_HOME_REPLANS);
      if (retryBad.length > 0) {
        for (const b of retryBad) {
          seatHomeRounds.set(b.seat, (seatHomeRounds.get(b.seat) ?? 0) + 1);
          barredLog.push({ what: b.call ? 'seat call' : b.late ? 'late line' : 'home line', ids: [b.seat, ...b.stations], check: 'home line far round on the drawn network', faults: b.faults });
          // A seat's second-pass line is barred to the stations it reached, so the next plan tries the
          // next way; a home line's seat gets none.
          if (b.call) lateBanned.add(`${b.seat}>${Math.min(b.stations[0]!, b.stations[1]!)}+${Math.max(b.stations[0]!, b.stations[1]!)}`);
          else if (b.late) {
            for (const x of b.stations) lateBanned.add(`${b.seat}>${x}`);
            if (b.stations.length === 2) lateBanned.add(`${b.seat}>${Math.min(b.stations[0]!, b.stations[1]!)}+${Math.max(b.stations[0]!, b.stations[1]!)}+beside`);
          }
          else noHomeSeats.add(b.seat);
        }
        out.now = plan();
        continue;
      }
      // A provincial seat without rail while a place of its polity under 5,000 on its landmass ends a
      // line: planned again with the seat joined first (largest first).
      const passed = seatsPassedOverIn(out.now).filter((id) => !seatsFirst.has(id));
      if (passed.length > 0 && seatRounds.now < MAX_HOME_REPLANS) {
        seatRounds.now++;
        for (const id of passed) seatsFirst.add(id);
        out.now = plan();
        continue;
      }
      // A branch moved off a station that then stops short, or ends a line where none may end: that
      // move is barred and the network planned again.
      const movedBad = movedBranchesBad(out.now).filter((k) => !lateBanned.has(k));
      if (movedBad.length > 0 && movedRounds.now < MAX_HOME_REPLANS) {
        movedRounds.now++;
        for (const k of movedBad) lateBanned.add(k);
        barredLog.push({ what: 'moved branch', ids: [], check: 'moved branch stops short or ends where no line may', faults: movedBad });
        out.now = plan();
        continue;
      }
      // A station crowded on the drawn track: a line whose track crowds it, and without which every one
      // of its stations keeps rail, is not laid, and the network is planned again.
      const crowder = crowdingLine(out.now);
      if (crowder && crowdRounds.now < MAX_HOME_REPLANS) {
        crowdRounds.now++;
        crowdingLines.add(crowder);
        barredLog.push({ what: 'main or bulk line', ids: crowder.split(':').map(Number), check: 'crowds a station on the drawn track', faults: [crowder] });
        out.now = plan();
        continue;
      }
      // A line end that stops short of a station on the drawn track: planned again with that end run on
      // to it in a second try (held as a seat's late line, and checked on the drawn network after).
      const shortNow = [...drawnStopShortEnds(state, [...existingPinnedRailRoutes, ...out.now], RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn)].filter(
        (k) => !runOnFirst.has(k) && !lateBanned.has(k) && !(railPlanReports.get(state)?.unreachableAhead ?? []).includes(k),
      );
      if (shortNow.length > 0 && runOnRounds.now < MAX_HOME_REPLANS) {
        runOnRounds.now++;
        for (const k of shortNow) runOnFirst.add(k);
        out.now = plan();
        continue;
      }
      // A seat's second-pass line with a stretch that, on the drawn network, is on no faster journey
      // of two places that trade (owner ruling 2026-11-19: rail is judged by travel time) is barred
      // from the station beyond that stretch, and the network planned again (rescale: a run-on from
      // Styub to Vyshl left Vyshl's line on to Puts carrying nothing).
      if (idleRounds.now < MAX_HOME_REPLANS) {
        const rep = railPlanReports.get(state);
        const pairs = (memo.economy ??= buildRailEconomy(state, baseRoutes)).pairs;
        const idleLandRoutes = baseRoutes
          .filter((r) => r.medium !== 'rail')
          .map((r) => (r.medium === 'land' && r.surface !== 'paved-road' ? { ...r, surface: 'unpaved-road' as const } : r));
        const idle = drawnIdleRailStretches(state, [...idleLandRoutes, ...existingPinnedRailRoutes, ...out.now], pairs, drawn);
        if (idle.size === 0 && simulatePostRailBase) {
          const postBase = simulatePostRailBase(baseRoutes, [...existingPinnedRailRoutes, ...out.now]);
          const postPairs = buildRailEconomy(state, postBase).pairs;
          for (const k of drawnIdleRailStretches(state, [...postBase, ...existingPinnedRailRoutes, ...out.now], postPairs, drawn)) {
            idle.add(k);
          }
        }
        const late = (rep?.lines ?? []).filter((l) => l.kind === 'late' && l.seatId !== undefined);
        const keys: string[] = [];
        const idleLateNoHome: number[] = [];
        for (const l of late) {
          const ids = l.stationIds;
          const from = ids.indexOf(l.seatId!);
          let hit = false;
          for (let k = 1; k < ids.length; k++) {
            if (!idle.has(`${Math.min(ids[k - 1]!, ids[k]!)}:${Math.max(ids[k - 1]!, ids[k]!)}`)) continue;
            hit = true;
            // The stretch's station farther along the line from the seat.
            const far = from >= 0 && from >= k ? ids[k - 1]! : ids[k]!;
            const key = `${l.seatId}>${far}`;
            if (!lateBanned.has(key) && !keys.includes(key)) keys.push(key);
          }
          if (hit && keys.length === 0) {
            // The idle stretch's near station was already banned (the late line passed through it
            // on the way to a farther destination): ban every remaining station on this late line.
            let added = false;
            for (const x of ids) {
              if (x === l.seatId) continue;
              const key = `${l.seatId}>${x}`;
              if (!lateBanned.has(key) && !keys.includes(key)) {
                keys.push(key);
                added = true;
              }
            }
            if (!added && !noHomeSeats.has(l.seatId!) && !idleLateNoHome.includes(l.seatId!)) {
              idleLateNoHome.push(l.seatId!);
            }
          }
        }
        if (keys.length > 0 || idleLateNoHome.length > 0) {
          idleRounds.now++;
          for (const key of keys) {
            lateBanned.add(key);
            barredLog.push({ what: 'late line', ids: key.split('>').map(Number), check: 'a stretch on no faster journey of two places that trade', faults: [key] });
          }
          for (const seatId of idleLateNoHome) {
            noHomeSeats.add(seatId);
            barredLog.push({ what: 'late line (seat gets no line)', ids: [seatId], check: 'a stretch on no faster journey of two places that trade', faults: [...idle] });
          }
          out.now = plan();
          continue;
        }
        const idleHomeSeats: number[] = [];
        for (const l of (rep?.lines ?? []).filter((x) => x.kind === 'home' && x.seatId !== undefined)) {
          if (noHomeSeats.has(l.seatId!) || idleHomeSeats.includes(l.seatId!)) continue;
          const ids = l.stationIds;
          for (let k = 1; k < ids.length; k++) {
            if (idle.has(`${Math.min(ids[k - 1]!, ids[k]!)}:${Math.max(ids[k - 1]!, ids[k]!)}`)) {
              idleHomeSeats.push(l.seatId!);
              break;
            }
          }
        }
        if (idleHomeSeats.length > 0) {
          idleRounds.now++;
          for (const seatId of idleHomeSeats) {
            noHomeSeats.add(seatId);
            barredLog.push({ what: 'home line', ids: [seatId], check: 'a stretch on no faster journey of two places that trade', faults: [...idle] });
          }
          out.now = plan();
          continue;
        }
        const idleMain = badMainLine(out.now, 'idle', idle);
        if (idleMain) {
          idleRounds.now++;
          for (const e of idleMain.ends) crowdingLines.add(e);
          barredLog.push({ what: 'main or bulk line', ids: idleMain.ends.flatMap((e) => e.split(':').map(Number)), check: 'a stretch on no faster journey of two places that trade', faults: idleMain.faults });
          out.now = plan();
          continue;
        }
      }
      // A main or bulk line whose drawn geometry creates a far-round detour, an unfixable
      // stop-short end, crowding, or a winding (> 1.4x) stretch is barred and the network planned again.
      if (mainDetourRounds.now < 2 * MAX_HOME_REPLANS) {
        const detourMain = badMainLine(out.now, 'farRound') ?? badMainLine(out.now, 'stopShort') ?? badMainLine(out.now, 'crowded') ?? badMainLine(out.now, 'winding') ?? badMainLine(out.now, 'passedSeat');
        if (detourMain) {
          mainDetourRounds.now++;
          for (const e of detourMain.ends) crowdingLines.add(e);
          barredLog.push({ what: 'main or bulk line', ids: detourMain.ends.flatMap((e) => e.split(':').map(Number)), check: 'far-round detour, stop-short end, or winding stretch on the drawn track', faults: detourMain.faults });
          out.now = plan();
          continue;
        }
      }
      const now = served(out.now);
      const lost = [...stepsOf.keys()].filter((id) => seat.has(id) && !now.has(id) && !exempt.has(id) && passedBeside(id, out.now));
      if (lost.length === 0) break;
      for (const id of lost) {
        exempt.add(id);
        for (const he of stepsOf.get(id)!) bar(he, false);
      }
    }
    out.now = plan();
  }
  return { out };
}

export type ReplanLoop = ReturnType<typeof replanLoop>;
