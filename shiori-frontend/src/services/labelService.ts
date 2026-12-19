import API from "./api";

/** A label as GET /labels returns it. Create and update answer without `optedOutConnectionIds`, so callers refetch. */
export interface Label {
  id: string;
  name: string;
  tags: string[];
  description?: string;
  /** Connections this label is switched off for. Missing in the answer of a create or an update. */
  optedOutConnectionIds?: string[];
}

export interface LabelInput {
  name: string;
  tags: string[];
}

/** Limits the backend enforces (Backend labelConfig.controller readLabelInput). */
export const LABEL_LIMITS = { name: 60, tags: 30, tag: 40 } as const;

export const getLabels = async (): Promise<Label[]> => {
  const res = await API.get<Label[]>("/labels");
  return res.data;
};

export const createLabel = async (data: LabelInput): Promise<Label> => {
  const res = await API.post<Label>("/labels", data);
  return res.data;
};

export const updateLabel = async (id: string, data: LabelInput): Promise<Label> => {
  const res = await API.put<Label>(`/labels/${encodeURIComponent(id)}`, data);
  return res.data;
};

export const deleteLabel = async (id: string): Promise<void> => {
  await API.delete(`/labels/${encodeURIComponent(id)}`);
};

/** Switches a label off (`optedOut: true`) or on for one mailbox. */
export const setLabelOptOut = async (labelId: string, connectionId: string, optedOut: boolean): Promise<void> => {
  await API.put(`/labels/${encodeURIComponent(labelId)}/connections/${encodeURIComponent(connectionId)}`, { optedOut });
};
