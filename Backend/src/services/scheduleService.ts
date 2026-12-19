import * as connectionRepo from "../repositories/connectionRepo";

// Both return null when the connection no longer exists (e.g. deleted between the ownership check and here).
export const saveSchedule = async (connectionId: string, updates: any): Promise<boolean> => {
  if (!(await connectionRepo.findById(connectionId))) return false;
  try {
    await connectionRepo.updateSchedule(connectionId, updates);
  } catch (e) {
    if ((e as { code?: string })?.code === "P2025") return false;
    throw e;
  }
  return true;
};

export const getSchedule = async (connectionId: string) => {
  const connection = await connectionRepo.findById(connectionId);
  return connection ? connectionRepo.toScheduleView(connection) : null;
};
