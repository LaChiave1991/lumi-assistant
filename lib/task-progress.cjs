function createProgressAggregator(parts = ['video', 'audio']) {
  const state = new Map(parts.map(part => [part, 0]));
  let last = 0;
  return {
    update(part, percent) {
      if (!state.has(part)) return last;
      const value = Math.max(0, Math.min(100, Number(percent) || 0));
      state.set(part, value);
      const average = [...state.values()].reduce((sum, item) => sum + item, 0) / state.size;
      last = Math.max(last, average);
      return last;
    },
    complete() {
      last = 100;
      return last;
    },
  };
}

module.exports = { createProgressAggregator };
