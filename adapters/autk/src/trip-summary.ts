import { AutkPlot, PlotEvent } from '@urban-toolkit/autk-plot';
import type { SelectionShares } from '@urban-toolkit/autk-plot';

const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0') + ':00');
const bins = ['0 to 5', '5 to 10', '10 to 15', '15 to 20', '20 to 25', '25 to 30', '30+'];

export function tripSummary(rows: Record<string, unknown>[], draw: (indices: number[]) => void) {
    const numeric = (value: unknown) =>
        typeof value === 'number' || typeof value === 'bigint' || (typeof value === 'string' && value.trim())
            ? Number(value) : NaN;
    const trips = rows.map(({ c4, c5, c6 }) => {
        const hour = numeric(c4), seconds = numeric(c5), fare = numeric(c6);
        if (!Number.isInteger(hour) || hour < 0 || hour > 23
            || !Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(fare))
            throw new Error('tripSummary expects hours 0 to 23, nonnegative duration seconds and numeric fares.');
        return { hour, seconds, fare, bin: Math.min(6, Math.floor(seconds / 300)) };
    });
    const all = trips.map((_, i) => i);
    function counts(indices: number[], key: 'hour' | 'bin') {
        const values: number[] = Array(key === 'hour' ? hours.length : bins.length).fill(0);
        for (const i of indices) values[trips[i][key]]++;
        return values;
    }
    const byHour = counts(all, 'hour'), byDuration = counts(all, 'bin');
    let selected: number[] | undefined;
    let redraw: (() => void) | undefined;

    function mount(host: HTMLElement) {
        const panel = document.createElement('section');
        panel.style.cssText = 'font:14px/1.5 system-ui;padding:6px 10px';
        const status = document.createElement('output');
        const charts = document.createElement('div');
        charts.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:12px';
        panel.append(status, charts);
        host.append(panel);

        function chart(key: 'hour' | 'bin', labels: string[], totals: number[]) {
            const div = document.createElement('div');
            div.dataset.tripChart = key;
            charts.append(div);
            const hourly = key === 'hour';
            return new AutkPlot(div, {
                type: 'barchart', width: 'auto', height: 240,
                collection: { type: 'FeatureCollection', features: labels.map((label, i) => ({
                    type: 'Feature', geometry: null, properties: { [key]: label, trips: totals[i] },
                })) },
                attributes: { axis: [key, 'trips'] },
                scales: { x: { domain: labels } },
                ticks: { x: { label: label => hourly && Number(label.slice(0, 2)) % 4 ? '' : label } },
                labels: { title: '', axis: [hourly ? 'Pickup hour (local time)' : 'Trip duration (minutes)', 'Trips'] },
                margins: { top: 22, right: 18, bottom: 52, left: 56 },
                events: hourly ? [PlotEvent.BRUSH_X] : [],
            });
        }
        const hourly = chart('hour', hours, byHour);
        const duration = chart('bin', bins, byDuration);

        function highlight(plot: AutkPlot, indices: number[] | undefined, key: 'hour' | 'bin', totals: number[]) {
            if (!indices) return plot.setSelection([]);
            const ids: number[] = [];
            const shares: SelectionShares = {};
            counts(indices, key).forEach((selectedUnits, i) => {
                if (!selectedUnits) return;
                ids.push(i);
                shares[i] = { feature: { selectedUnits, totalUnits: totals[i] } };
            });
            plot.setSelection(ids, shares);
        }

        function filter(keys?: readonly string[]) {
            const subset = keys?.length ? (selected ?? all).filter(i => keys.includes(hours[trips[i].hour])) : selected;
            highlight(duration, subset, 'bin', byDuration);
            const active = subset ?? all;
            const mean = (field: 'fare' | 'seconds') =>
                active.reduce((sum, i) => sum + trips[i][field], 0) / active.length;
            const summary = active.length
                ? '$' + mean('fare').toFixed(2) + ' avg fare · ' + (mean('seconds') / 60).toFixed(1) + ' min avg'
                : 'No matching trips';
            status.textContent = active.length.toLocaleString('en-US') + (active.length === 1 ? ' trip · ' : ' trips · ') + summary;
            draw(selected ? active : []);
        }
        redraw = () => {
            highlight(hourly, selected, 'hour', byHour);
            filter();
        };
        hourly.events.on(PlotEvent.BRUSH_X, ({ extent }) => {
            const x = extent?.data?.x;
            if (x?.kind === 'categorical' && x.keys.length) filter(x.keys);
            else redraw?.();
        });
        redraw();
        return () => {
            redraw = undefined;
            hourly.destroy();
            duration.destroy();
            panel.remove();
        };
    }

    return {
        mount,
        update(indices: number[] | undefined) {
            selected = indices;
            redraw?.();
        },
    };
}
