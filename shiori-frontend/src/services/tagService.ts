import API from "./api";

/** Tags this account used before for a label name (Backend tag.controller). The keyword is required. */
export const getTagSuggestions = async (keyword: string): Promise<string[]> => {
  const res = await API.get<{ tags: string[] }>("/tags/suggestions", { params: { keyword } });
  return res.data.tags;
};
