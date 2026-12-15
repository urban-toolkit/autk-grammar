import type { AutkMap } from '@urban-toolkit/autk-map';
import type { MapParam } from '@urban-toolkit/the-urban-grammar';

const presets = ['google', 'apple', 'osm', 'light', 'dark'] as const;

/** Check bindings before allocating a map, including specs that bypass schema validation. */
export function checkParams(params: MapParam[], layers: string[]): void {
    if (!Array.isArray(params)) throw new Error('map.params must be an array.');
    const names = new Set<string>();
    const targets = new Set<string>();
    for (const p of params) {
        if (!p || typeof p.name !== 'string' || !p.name.trim() || names.has(p.name))
            throw new Error('Map parameters need unique, nonempty names.');
        const name = p.name;
        names.add(name);
        if (p.target === 'style') {
            if ('layer' in p || !presets.includes(p.value)) throw new Error('Invalid style parameter ' + p.name);
        } else {
            if (!layers.includes(p.layer)) throw new Error('Unknown layer for parameter ' + p.name);
            if (p.target === 'opacity') {
                if (!Number.isFinite(p.value) || p.value < 0 || p.value > 1)
                    throw new Error('Opacity must be between 0 and 1 for ' + p.name);
            } else if (p.target !== 'showBorders' || typeof p.value !== 'boolean') {
                throw new Error('Invalid map parameter ' + name);
            }
        }
        const key = p.target === 'style' ? 'style' : p.target + ':' + p.layer;
        if (targets.has(key)) throw new Error('Duplicate map parameter target ' + key);
        targets.add(key);
    }
}

export function applyParam(map: AutkMap, p: MapParam): void {
    if (p.target === 'style') map.style.setPredefinedStyle(p.value);
    else if (p.target === 'opacity') map.updateRenderInfo(p.layer, { opacity: p.value });
    else map.updateRenderInfo(p.layer, { showBorders: p.value });
}

/** Bind native controls to the live map. The host owns the container, the run owns only its controls. */
export function mountParams(host: HTMLElement, map: AutkMap, params: MapParam[]): () => void {
    const group = document.createElement('div');
    group.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:8px 12px;font:14px system-ui';
    const events = new AbortController();
    const { signal } = events;
    for (const p of params) {
        const label = document.createElement('label');
        label.style.cssText = 'display:inline-flex;align-items:center;gap:6px';
        label.textContent = p.name;
        if (p.target === 'style') {
            const select = document.createElement('select');
            for (const value of presets)
                select.add(new Option(value === 'osm' ? 'OSM' : value[0].toUpperCase() + value.slice(1), value));
            select.value = p.value;
            select.addEventListener('change', () => {
                const value = presets[select.selectedIndex];
                if (value) applyParam(map, { ...p, value });
            }, { signal });
            label.append(select);
        } else if (p.target === 'opacity') {
            const input = document.createElement('input');
            input.type = 'range';
            input.min = '0';
            input.max = '1';
            // A hundredth step silently rounds an initial value such as 0.375 in HTML.
            input.step = Math.round(p.value * 100) / 100 === p.value ? '0.01' : 'any';
            input.value = String(p.value);
            input.setAttribute('aria-label', p.name);
            const output = document.createElement('output');
            output.style.minWidth = '4ch';
            const display = () => {
                output.value = Math.round(input.valueAsNumber * 100) + '%';
                input.setAttribute('aria-valuetext', output.value);
            };
            display();
            input.addEventListener('input', () => {
                display();
                applyParam(map, { ...p, value: input.valueAsNumber });
            }, { signal });
            label.append(input);
            const slider = document.createElement('span');
            slider.style.cssText = 'display:inline-flex;align-items:center;gap:6px';
            slider.append(label, output);
            group.append(slider);
            continue;
        } else {
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = p.value;
            input.addEventListener('change', () => applyParam(map, { ...p, value: input.checked }), { signal });
            label.prepend(input);
        }
        group.append(label);
    }
    host.append(group);
    return () => { events.abort(); group.remove(); };
}
