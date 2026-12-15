import { UserId } from "../types/ids";
import * as profileRepo from "../repositories/profileRepo";

export const saveSchedule = async (userId: UserId, updates: any) => {
  const user = await profileRepo.findById(userId);

  if (!user) throw new Error("User not found");

  await profileRepo.updateSchedule(userId, updates);
};

export const getSchedule = async (userId: UserId) => {
  const user = await profileRepo.findById(userId);

  if (!user) throw new Error("User not found");

  return profileRepo.toScheduleView(user);
};
