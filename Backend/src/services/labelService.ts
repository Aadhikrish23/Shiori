import { UserId } from "../types/ids";
import * as labelRepo from "../repositories/labelConfigRepo";

export const getLabels = (userId: UserId) => {
  return labelRepo.getAllLabels(userId);
};

export const createLabel = (userId: UserId, name: string, tags: string[],description:string) => {
  return labelRepo.createLabel(userId, name, tags,description);
};

export const updateLabel = (
  userId: UserId,
  id: string,
  name: string,
  tags: string[],description:string
) => {
  return labelRepo.updateLabel(userId, id, name, tags,description);
};

export const deleteLabel = (userId: UserId, id: string) => {
  return labelRepo.deleteLabel(userId, id);
};