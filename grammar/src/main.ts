import { IEngine } from "./interfaces";
import { dataPhases } from "./phases";
import { UrbanSpec, EngineOptions } from "./types";

export function createEngine(options: EngineOptions): IEngine{
    const { spec, adapters } = options;

    // TODO check if schema is respected

    let _context: unknown;

    async function run() {
        let context: unknown;
        // The sources of each phase, refused before anything runs.
        const { before, after } = dataPhases(spec);

        // A workspace's CRS and grid are set before any table is loaded into it.
        if(spec.workspaces?.length && adapters.db.resolveWorkspaces)
            context = await adapters.db.resolveWorkspaces(context, spec.workspaces);

        for(const source of before) {
            context = await adapters.db.resolveSource(context, source);
        }

        if(spec.compute)
            for(const compute of spec.compute) {
                context = await adapters.compute.resolveCompute(context, compute);
            }

        // The sources after compute read what the passes kept in the database.
        for(const source of after) {
            context = await adapters.db.resolveSource(context, source);
        }

        // Tile-only maps still need the default workspace for projection and camera coordinates.
        if (!context && spec.map && adapters.db.resolveWorkspaces &&
            [spec.map].flat().some(map => map.basemap || (map.terrain && 'tileSource' in map.terrain)))
            context = await adapters.db.resolveWorkspaces(context, []);

        if(spec.map){
            if(Array.isArray(spec.map))
                for(let i = 0; i < spec.map.length; i++){
                    let map = spec.map[i];
                    await adapters.map.resolveMap(context, map, i);
                }
            else
                await adapters.map.resolveMap(context, spec.map);
        }

        if(spec.plot){
            if(Array.isArray(spec.plot))
                for(let i = 0; i < spec.plot.length; i++)
                    await adapters.plot.resolvePlot(context, spec.plot[i], i);
            else
                await adapters.plot.resolvePlot(context, spec.plot);
        }

        _context = context;
    }

    function updatedSpec(spec: UrbanSpec) {
        console.log("Spec to update", spec);
        // TODO
        return new Promise<void>((resolve) => {
            resolve();
        });
    }

    function destroy() {
        // TODO
        console.log("Function not implemented yet");
    }

    return { run, updatedSpec, destroy, get context() { return _context; } };
}

