import * as labelRepo from "../repositories/labelConfigRepo";

type Describer = (data: { name: string; tags: string[] }) => Promise<string>;
let describer: Describer | null = null;
// Tests replace the AI call here.
export const setLabelDescriber = (fake: Describer | null) => {
  describer = fake;
};

// The AI client is loaded on first use: it refuses to load without AI_SERVICE_URL, and only create/update need it.
export const describeLabel: Describer = async (data) =>
  describer ? describer(data) : (await import("./aiService")).generateLabelDescription(data);

export const findOwnedLabel = (accountId: string, id: string) => labelRepo.findOwnedLabel(accountId, id);

export const getLabels = (accountId: string) => labelRepo.getAllLabels(accountId);

export const createLabel = (accountId: string, name: string, tags: string[], description: string) =>
  labelRepo.createLabel(accountId, name, tags, description);

export const updateLabel = (
  accountId: string,
  id: string,
  name: string,
  tags: string[],
  description: string,
) => labelRepo.updateLabel(accountId, id, name, tags, description);

export const deleteLabel = (accountId: string, id: string) => labelRepo.deleteLabel(accountId, id);

// False when the label or the connection is not the account's.
export const setLabelOptOut = (
  accountId: string,
  labelId: string,
  connectionId: string,
  optedOut: boolean,
) => labelRepo.setOptOut(accountId, labelId, connectionId, optedOut);
