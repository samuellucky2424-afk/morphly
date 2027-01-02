const DELETED = Symbol('deleted');

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function strip(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createMemoryFirestore() {
  const docs = new Map();
  let chain = Promise.resolve();

  function read(path, overlay) {
    if (overlay?.has(path)) {
      const value = overlay.get(path);
      return value === DELETED ? undefined : value;
    }
    return docs.has(path) ? docs.get(path) : undefined;
  }

  function snapshotDoc(path, row, overlay) {
    const id = path.split('/').at(-1);
    const exists = row !== undefined;
    return {
      id,
      exists,
      ref: makeRef(path, overlay),
      data() {
        return exists ? clone(row) : undefined;
      },
    };
  }

  function matching(name, filters, overlay) {
    const prefix = `${name}/`;
    const paths = new Set();
    for (const path of docs.keys()) {
      if (path.startsWith(prefix) && !path.slice(prefix.length).includes('/')) paths.add(path);
    }
    if (overlay) {
      for (const [path, value] of overlay) {
        if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/')) continue;
        if (value === DELETED) paths.delete(path);
        else paths.add(path);
      }
    }
    const rows = [];
    for (const path of paths) {
      const row = read(path, overlay);
      if (!row) continue;
      const ok = filters.every((filter) => {
        const actual = row[filter.field];
        if (filter.op === '==') return actual === filter.value;
        if (filter.op === '>=') return actual >= filter.value;
        if (filter.op === '<=') return actual <= filter.value;
        if (filter.op === '>') return actual > filter.value;
        if (filter.op === '<') return actual < filter.value;
        throw new Error(`Unsupported operator ${filter.op}`);
      });
      if (ok) rows.push({ path, row });
    }
    return rows;
  }

  function querySnapshot(query, overlay) {
    const { name, filters, limitCount, orders, cursor, fields } = query;
    const candidates = matching(name, filters, overlay).filter(({ row }) => orders.every(({ field }) => row[field] !== undefined));
    candidates.sort((left, right) => {
      for (const { field, direction } of orders) {
        const comparison = left.row[field] < right.row[field] ? -1 : left.row[field] > right.row[field] ? 1 : 0;
        if (comparison) return direction === 'desc' ? -comparison : comparison;
      }
      return left.path.localeCompare(right.path);
    });
    const offset = !cursor ? 0 : 1 + candidates.findIndex(candidate => (cursor.ref?.path ? candidate.path === cursor.ref.path : candidate.row[orders[0]?.field] === cursor));
    const rows = candidates.slice(offset, offset + limitCount);
    return {
      size: rows.length,
      empty: rows.length === 0,
      docs: rows.map(({ path, row }) => snapshotDoc(path, fields ? Object.fromEntries(fields.filter(key => key in row).map(key => [key, row[key]])) : row, overlay)),
    };
  }

  function makeQuery(name, filters = [], limitCount = Number.POSITIVE_INFINITY, overlay = null, orders = [], cursor = null, fields = null) {
    return {
      name,
      filters,
      limitCount,
      orders,
      cursor,
      fields,
      where(field, op, value) {
        return makeQuery(name, [...filters, { field, op, value }], limitCount, overlay, orders, cursor, fields);
      },
      limit(count) {
        return makeQuery(name, filters, count, overlay, orders, cursor, fields);
      },
      orderBy(field, direction = 'asc') {
        return makeQuery(name, filters, limitCount, overlay, [...orders, { field, direction }], cursor, fields);
      },
      startAfter(after) {
        return makeQuery(name, filters, limitCount, overlay, orders, after, fields);
      },
      select(...projection) {
        return makeQuery(name, filters, limitCount, overlay, orders, cursor, projection);
      },
      get() {
        return Promise.resolve(querySnapshot(this, overlay));
      },
    };
  }

  function makeRef(path, overlay = null) {
    const id = path.split('/').at(-1);
    return {
      path,
      id,
      collection: (name) => makeCollection(`${path}/${name}`),
      get: async () => snapshotDoc(path, read(path, overlay), overlay),
      set: (data, options) => runTransaction(async (tx) => tx.set(makeRef(path), data, options)),
      create: (data) => runTransaction(async (tx) => tx.create(makeRef(path), data)),
      update: (data) => runTransaction(async (tx) => tx.update(makeRef(path), data)),
      delete: () => runTransaction(async (tx) => tx.delete(makeRef(path))),
    };
  }

  function applyWrite(overlay, path, value) {
    overlay.set(path, value);
  }

  function runTransaction(fn) {
    const run = chain.then(async () => {
      const overlay = new Map();
      const tx = {
        get: async (target) => {
          if (target?.path) return snapshotDoc(target.path, read(target.path, overlay), overlay);
          return querySnapshot(target, overlay);
        },
        create(target, data) {
          if (read(target.path, overlay)) throw new Error('Record already exists');
          applyWrite(overlay, target.path, strip(data));
        },
        set(target, data, options) {
          const current = read(target.path, overlay);
          const next = options?.merge && current ? { ...current, ...strip(data) } : strip(data);
          applyWrite(overlay, target.path, next);
        },
        update(target, data) {
          const current = read(target.path, overlay);
          if (!current) throw new Error('Record not found');
          applyWrite(overlay, target.path, { ...current, ...strip(data) });
        },
        delete(target) {
          applyWrite(overlay, target.path, DELETED);
        },
      };
      const result = await fn(tx);
      for (const [path, value] of overlay) {
        if (value === DELETED) docs.delete(path);
        else docs.set(path, clone(value));
      }
      return result;
    });
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  function makeCollection(name) {
    return { ...makeQuery(name), doc: (id) => makeRef(`${name}/${id}`) };
  }

  return {
    collection: makeCollection,
    runTransaction,
    async getAll(...refs) {
      if (refs.length) return Promise.all(refs.map((ref) => ref.get()));
      return [...docs.entries()].map(([path, row]) => ({ path, ...clone(row) }));
    },
  };
}
