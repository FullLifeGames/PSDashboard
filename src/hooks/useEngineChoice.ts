import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BUILTIN_ENGINE, CONTRIBUTED_ENGINES, SELECTED_ENGINE_KEY, engineIdForUrl, loadAddedEngines, saveAddedEngines,
  type EngineEntry,
} from '../lib/engines/registry';
import { setSelectedEngine } from '../lib/eval/engine-setting';
import { readStored, writeStored } from '../lib/browser-storage';

const readSelectedId = (): string => readStored(SELECTED_ENGINE_KEY) ?? BUILTIN_ENGINE.id;

/** The engines on offer and the one chosen; a switch drops the evaluation and game graph of the engine before. */
export function useEngineChoice(onSwitch: () => void) {
  const [added, setAdded] = useState(loadAddedEngines);
  const [selectedId, setSelectedId] = useState(readSelectedId);
  const engines = useMemo(() => [BUILTIN_ENGINE, ...CONTRIBUTED_ENGINES, ...added], [added]);
  const selected = engines.find(engine => engine.id === selectedId) ?? BUILTIN_ENGINE;
  useEffect(() => {
    setSelectedEngine(selected);
  }, [selected]);
  const choose = useCallback((engine: EngineEntry) => {
    setSelectedEngine(engine);
    writeStored(SELECTED_ENGINE_KEY, engine.id);
    setSelectedId(engine.id);
    onSwitch();
  }, [onSwitch]);
  const select = useCallback((id: string) => choose(engines.find(engine => engine.id === id) ?? BUILTIN_ENGINE), [engines, choose]);
  const add = useCallback((name: string, url: string) => {
    const entry: EngineEntry = { id: engineIdForUrl(url), name, url, source: 'added' };
    const next = [...added.filter(engine => engine.id !== entry.id), entry];
    saveAddedEngines(next);
    setAdded(next);
    choose(entry);
  }, [added, choose]);
  const remove = useCallback((id: string) => {
    const next = added.filter(engine => engine.id !== id);
    saveAddedEngines(next);
    setAdded(next);
    if (id === selectedId) choose(BUILTIN_ENGINE);
  }, [added, selectedId, choose]);
  return { engines, selected, select, add, remove };
}

export type EngineChoice = ReturnType<typeof useEngineChoice>;
