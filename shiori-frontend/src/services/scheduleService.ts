import API from "./api";
import type { ScheduleView } from "./connectionService";

/** The fields a client may set (Backend scheduleService.validateSchedule); any of them may be left out. */
export interface ScheduleUpdate {
  enabled?: boolean;
  type?: "interval" | "daily";
  /** 1 to 10080 */
  intervalMinutes?: number;
  /** 1 to 365 */
  dailyInterval?: number;
  /** HH:MM */
  dailyTime?: string;
}

export const getSchedule = async (connectionId: string): Promise<ScheduleView> => {
  const res = await API.get<ScheduleView>(`/schedule/${encodeURIComponent(connectionId)}`);
  return res.data;
};

export const saveSchedule = async (connectionId: string, data: ScheduleUpdate): Promise<void> => {
  await API.put(`/schedule/${encodeURIComponent(connectionId)}`, data);
};
