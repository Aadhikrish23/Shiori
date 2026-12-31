import * as tagLibraryRepo from "../repositories/tagLibraryRepo";

export const getTagSuggestions = (accountId: string, keyword: string) =>
  tagLibraryRepo.getTopTags(accountId, keyword, 8);
