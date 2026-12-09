export const createKeyedMutex = () => {
    const locks = new Map();

    const runExclusive = async (key, fn) => {
        const lockKey = String(key);
        const previous = locks.get(lockKey) || Promise.resolve();

        let release;
        const current = new Promise((resolve) => {
            release = resolve;
        });

        const chain = previous.then(() => current);
        locks.set(lockKey, chain);

        try {
            await previous;
            return await fn();
        } finally {
            release();
            // Chỉ xóa key khi không còn job nào khác đang chờ phía sau
            if (locks.get(lockKey) === chain) {
                locks.delete(lockKey);
            }
        }
    };

    return { runExclusive };
};