/** Houston heat index: NWS Rothfusz regression over a summer-evening model, or live readings on request. */
export function heatIndex(tF: number, rh: number): number {
  const simple = 0.5 * (tF + 61 + (tF - 68) * 1.2 + rh * 0.094);
  if ((simple + tF) / 2 < 80) return simple;
  let hi =
    -42.379 +
    2.04901523 * tF +
    10.14333127 * rh -
    0.22475541 * tF * rh -
    0.00683783 * tF * tF -
    0.05481717 * rh * rh +
    0.00122874 * tF * tF * rh +
    0.00085282 * tF * rh * rh -
    0.00000199 * tF * tF * rh * rh;
  if (rh < 13 && tF >= 80 && tF <= 112)
    hi -= ((13 - rh) / 4) * Math.sqrt((17 - Math.abs(tF - 95)) / 17);
  else if (rh > 85 && tF >= 80 && tF <= 87) hi += ((rh - 85) / 10) * ((87 - tF) / 5);
  return hi;
}
export const heatLevel = (hi: number) =>
  hi >= 125
    ? 'Extreme danger'
    : hi >= 103
      ? 'Danger'
      : hi >= 90
        ? 'Extreme caution'
        : hi >= 80
          ? 'Caution'
          : 'Comfortable';

export type Reading = { temp: number; rh: number; live: boolean };

export class Weather {
  private live: { temp: number; rh: number } | null = null;

  /** Simulated 7 pm August reading: storms drop the temperature and saturate the air. */
  read(rain: number, seconds: number): Reading {
    if (this.live) return { ...this.live, live: true };
    const drift = Math.sin(seconds / 47) * 0.6 - Math.min(3, seconds / 600);
    return {
      temp: 93.5 + drift - rain * 14,
      rh: Math.min(97, 58 - drift * 2 + rain * 34),
      live: false,
    };
  }

  get isLive() {
    return this.live !== null;
  }

  /** Current conditions from Open-Meteo. Only called when the player asks for it. */
  async goLive(): Promise<boolean> {
    try {
      const res = await fetch(
        'https://api.open-meteo.com/v1/forecast?latitude=29.76&longitude=-95.37&current=temperature_2m,relative_humidity_2m&temperature_unit=fahrenheit',
        { signal: AbortSignal.timeout(8000) },
      );
      const j = (await res.json()) as {
        current?: { temperature_2m?: number; relative_humidity_2m?: number };
      };
      const temp = j.current?.temperature_2m;
      const rh = j.current?.relative_humidity_2m;
      if (!res.ok || typeof temp !== 'number' || typeof rh !== 'number') return false;
      this.live = { temp, rh };
      return true;
    } catch {
      return false;
    }
  }
  simulate() {
    this.live = null;
  }
}
