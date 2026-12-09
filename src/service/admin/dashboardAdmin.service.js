import { role } from "../../data/user.data.js";
import { reportStatuses } from "../../data/ticket.data.js";
import { USER_REPOSITORY } from "../../repository/user.repository.js";
import { MESSAGE_REPOSITORY } from "../../repository/message.repository.js";
import { CALL_REPOSITORY } from "../../repository/call.repository.js";
import { TICKET_REPOSITORY } from "../../repository/ticket.repository.js";
import { CHATBOT_LOG_REPOSITORY } from "../../repository/chatbotLog.repository.js";
import { REDIS } from "../../cache/redis.js";

const CACHE_TTL = {
  KPIS: 120,
  ENGAGEMENT_VOLUME: 300,
  FEATURE_ADOPTION: 300,
  CALL_STATUS: 300,
  CLOUD_STORAGE: 600,
};

const onDashboardCache = async ({ key, ttl, forceRefresh = false, fetchData }) => {
  if (!forceRefresh) {
    try {
      const cached = await REDIS.redisGet(key);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch (error) {
      console.error(`Redis get error (${key}):`, error.message);
    }
  }

  const data = await fetchData();

  try {
    await REDIS.redisSet({
      key,
      value: JSON.stringify(data),
      ttl,
    });
  } catch (error) {
    console.error(`Redis set error (${key}):`, error.message);
  }

  return data;
};

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const CALL_FAILED_ALERT_THRESHOLD_PERCENT = 5;

//KPIs
const parseDateRange = ({ fromDate, toDate }) => {
  if (!fromDate || !toDate) {
    throw new Error("From date and to date are required.");
  }

  if (!DATE_REGEX.test(fromDate) || !DATE_REGEX.test(toDate)) {
    throw new Error("Invalid date format. Expected YYYY-MM-DD.");
  }

  const currentStart = new Date(`${fromDate}T00:00:00.000+07:00`);
  const currentEnd = new Date(`${toDate}T23:59:59.999+07:00`);

  if (Number.isNaN(currentStart.getTime()) || Number.isNaN(currentEnd.getTime())) {
    throw new Error("Invalid date value.");
  }

  if (currentStart > currentEnd) {
    throw new Error("From Date must be less than or equal to To Date.");
  }

  //lấy thời gian phía trước = với số ngày đang check 
  const periodMs = currentEnd.getTime() - currentStart.getTime() + 1;
  const prevEnd = new Date(currentStart.getTime() - 1);
  const prevStart = new Date(currentStart.getTime() - periodMs);

  return { currentStart, currentEnd, prevStart, prevEnd };
};

const calculateChangePercent = (current, previous) => {
  if (previous === 0) {
    return current === 0 ? 0 : 100;
  }
  return Number((((current - previous) / previous) * 100).toFixed(1));
};

const onGetKPIs = async ({ fromDate, toDate, forceRefresh = false } = {}) => {
  const { currentStart, currentEnd, prevStart, prevEnd } = parseDateRange({
    fromDate,
    toDate,
  });

  return onDashboardCache({
    key: `dashboard:kpis:${fromDate}:${toDate}`,
    ttl: CACHE_TTL.KPIS,
    forceRefresh,
    fetchData: async () => {
      //filter cho 2 khoảng thời gian
      const currentRangeFilter = { $gte: currentStart, $lte: currentEnd };
      const prevRangeFilter = { $gte: prevStart, $lte: prevEnd };

      const [
        newUsersCurrent,
        newUsersPrev,
        totalUsers,
        messagesCurrent,
        messagesPrev,
        callsCurrent,
        callsPrev,
        avgDurationSeconds,
        pendingReports,
      ] = await Promise.all([
        USER_REPOSITORY.countData({
          filters: { role: role.CLIENT, createdAt: currentRangeFilter },
        }),
        USER_REPOSITORY.countData({
          filters: { role: role.CLIENT, createdAt: prevRangeFilter },
        }),
        USER_REPOSITORY.countData({
          filters: { role: role.CLIENT },
        }),

        MESSAGE_REPOSITORY.countData({
          filters: { createdAt: currentRangeFilter },
        }),
        MESSAGE_REPOSITORY.countData({
          filters: { createdAt: prevRangeFilter },
        }),

        CALL_REPOSITORY.countData({
          filters: { createdAt: currentRangeFilter },
        }),
        CALL_REPOSITORY.countData({
          filters: { createdAt: prevRangeFilter },
        }),
        CALL_REPOSITORY.getAvgDuration({
          filters: { createdAt: currentRangeFilter },
        }),

        TICKET_REPOSITORY.countPendingByTargetType(),
      ]);

      return {
        newUsers: {
          value: newUsersCurrent,
          changePercent: calculateChangePercent(newUsersCurrent, newUsersPrev),
          totalUsers,
        },
        messageVolume: {
          value: messagesCurrent,
          changePercent: calculateChangePercent(messagesCurrent, messagesPrev),
        },
        oneOnOneCalls: {
          value: callsCurrent,
          changePercent: calculateChangePercent(callsCurrent, callsPrev),
          avgDurationSeconds,
        },
        pendingReports,
      };
    },
  });
};

//ENGAGEMENT
const formatDateDisplay = (yyyyMmDd) => {
  const [year, month, day] = yyyyMmDd.split("-");
  return {
    short: `${day}/${month}`,
    full: `${day}/${month}/${year}`,
  };
};

const buildDayKeys = (fromDate, toDate) => {
  const keys = [];
  const cursor = new Date(`${fromDate}T00:00:00.000Z`);
  const end = new Date(`${toDate}T00:00:00.000Z`);

  while (cursor <= end) {
    keys.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
};

const onGetEngagementVolume = async ({ fromDate, toDate, forceRefresh = false } = {}) => {
  const { currentStart, currentEnd } = parseDateRange({ fromDate, toDate });

  return onDashboardCache({
    key: `dashboard:volume:${fromDate}:${toDate}`,
    ttl: CACHE_TTL.ENGAGEMENT_VOLUME,
    forceRefresh,
    fetchData: async () => {
      const granularity = fromDate === toDate ? "hour" : "day";

      const [messageRows, callRows] = await Promise.all([
        MESSAGE_REPOSITORY.aggregateVolumeByTime({
          startDate: currentStart,
          endDate: currentEnd,
          granularity,
        }),
        CALL_REPOSITORY.aggregateVolumeByTime({
          startDate: currentStart,
          endDate: currentEnd,
          granularity,
        }),
      ]);

      const messageMap = new Map(messageRows.map((row) => [row._id, row.count]));
      const callMap = new Map(callRows.map((row) => [row._id, row.count]));

      if (granularity === "hour") {
        const { full: fullDate } = formatDateDisplay(fromDate);
        const points = Array.from({ length: 24 }, (_, hour) => {
          const hourLabel = `${String(hour).padStart(2, "0")}:00`;
          return {
            label: hourLabel,
            fullLabel: `${fullDate} ${hourLabel}`,
            messages: messageMap.get(hourLabel) ?? 0,
            calls: callMap.get(hourLabel) ?? 0,
          };
        });

        return { granularity, points };
      }

      const dayKeys = buildDayKeys(fromDate, toDate);
      const points = dayKeys.map((dayKey) => {
        const { short, full } = formatDateDisplay(dayKey);
        return {
          label: short,
          fullLabel: full,
          messages: messageMap.get(dayKey) ?? 0,
          calls: callMap.get(dayKey) ?? 0,
        };
      });

      return { granularity, points };
    },
  });
};

const onGetFeatureAdoption = async ({ fromDate, toDate, forceRefresh = false } = {}) => {
  const { currentStart, currentEnd } = parseDateRange({ fromDate, toDate });

  return onDashboardCache({
    key: `dashboard:adoption:${fromDate}:${toDate}`,
    ttl: CACHE_TTL.FEATURE_ADOPTION,
    forceRefresh,
    fetchData: async () => {
      const currentRangeFilter = { $gte: currentStart, $lte: currentEnd };

      const [
        totalCallsCount,
        sharedCallsCount,
        transcriptsCreatedCount,
        chatbotQueriesCount,
      ] = await Promise.all([
        CALL_REPOSITORY.countData({
          filters: { createdAt: currentRangeFilter },
        }),
        CALL_REPOSITORY.countData({
          filters: {
            createdAt: currentRangeFilter,
            hasScreenShare: true,
          },
        }),
        CALL_REPOSITORY.countData({
          filters: {
            createdAt: currentRangeFilter,
            transcript: { $exists: true, $ne: null, $not: { $size: 0 } },
          },
        }),
        CHATBOT_LOG_REPOSITORY.countData({
          filters: {
            createdAt: currentRangeFilter,
            status: "success",
          },
        }),
      ]);

      const percentage =
        totalCallsCount > 0
          ? Math.round((sharedCallsCount / totalCallsCount) * 100)
          : 0;

      return {
        screenSharing: {
          percentage,
          sharedCallsCount,
          totalCallsCount,
        },
        aiFeatures: {
          chatbotQueriesCount,
          transcriptsCreatedCount,
        },
      };
    },
  });
};

const onGetCallStatus = async ({ fromDate, toDate, forceRefresh = false } = {}) => {
  const { currentStart, currentEnd } = parseDateRange({ fromDate, toDate });

  return onDashboardCache({
    key: `dashboard:call-status:${fromDate}:${toDate}`,
    ttl: CACHE_TTL.CALL_STATUS,
    forceRefresh,
    fetchData: async () => {
      const { completedCount, missedCount, failedCount } =
        await CALL_REPOSITORY.aggregateCallStatus({
          startDate: currentStart,
          endDate: currentEnd,
        });

      const totalCalls = completedCount + missedCount + failedCount;
      const toPercent = (count) =>
        totalCalls > 0 ? Number(((count / totalCalls) * 100).toFixed(1)) : 0;

      const failedRatePercent = toPercent(failedCount);

      return {
        totalCalls,
        failedRatePercent,
        failedAlertThresholdPercent: CALL_FAILED_ALERT_THRESHOLD_PERCENT,
        segments: [
          {
            key: "completed",
            label: "Completed",
            count: completedCount,
            percentage: toPercent(completedCount),
            color: "#10B981",
          },
          {
            key: "missed",
            label: "Missed",
            count: missedCount,
            percentage: toPercent(missedCount),
            color: "#F59E0B",
          },
          {
            key: "failed",
            label: "Failed",
            count: failedCount,
            percentage: failedRatePercent,
            color: "#EF4444",
          },
        ],
      };
    },
  });
};

const onGetRecentReports = async ({ limit = 10 } = {}) => {
  const parsedLimit = Math.min(10, Math.max(1, Number(limit) || 10));

  const result = await TICKET_REPOSITORY.findManyByAdmin({
    filters: { status: reportStatuses.PENDING },
    page: 1,
    limit: parsedLimit,
  });

  const items = (result?.reports ?? []).map((report) => ({
    id: report.id,
    targetType: report.targetType,
    targetUser: {
      id: report.targetUser?.id || "",
      fullname: report.targetUser?.fullName || "",
      username: report.targetUser?.username || null,
      avatar: report.targetUser?.avatar || null,
    },
    reason: report.reason,
    description: report.reporterNote || null,
    createdAt: report.createdAt,
  }));

  return {
    totalPending: result?.pagination?.total ?? items.length,
    items,
  };
};

const onGetCloudStorage = async ({ forceRefresh = false } = {}) => {
  return onDashboardCache({
    key: "dashboard:cloud-storage",
    ttl: CACHE_TTL.CLOUD_STORAGE,
    forceRefresh,
    fetchData: async () => {
      const rows = await MESSAGE_REPOSITORY.aggregateStorageUsage();

      let videoBytes = 0;
      let imageBytes = 0;
      let documentBytes = 0;
      let totalFilesCount = 0;

      for (const row of rows) {
        const bytes = row.usedBytes ?? 0;
        const count = row.filesCount ?? 0;
        totalFilesCount += count;

        if (row._id === "video") {
          videoBytes += bytes;
        } else if (row._id === "image") {
          imageBytes += bytes;
        } else {
          documentBytes += bytes;
        }
      }

      const totalUsedBytes = videoBytes + imageBytes + documentBytes;
      const toPercent = (bytes) =>
        totalUsedBytes > 0
          ? Number(((bytes / totalUsedBytes) * 100).toFixed(1))
          : 0;

      return {
        totalUsedBytes,
        totalFilesCount,
        breakdown: [
          {
            key: "video",
            label: "Video",
            usedBytes: videoBytes,
            percentage: toPercent(videoBytes),
            color: "#7C3AED",
          },
          {
            key: "image",
            label: "Images",
            usedBytes: imageBytes,
            percentage: toPercent(imageBytes),
            color: "#3B82F6",
          },
          {
            key: "document",
            label: "Documents / Other",
            usedBytes: documentBytes,
            percentage: toPercent(documentBytes),
            color: "#06B6D4",
          },
        ],
      };
    },
  });
};

export const DASHBOARD_ADMIN_SERVICE = {
  onGetKPIs,
  onGetEngagementVolume,
  onGetFeatureAdoption,
  onGetCallStatus,
  onGetCloudStorage,
  onGetRecentReports,
};