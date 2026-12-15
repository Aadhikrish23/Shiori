import * as tagLibraryRepo from "../repositories/tagLibraryRepo";

export const getTagSuggestions = (keyword: string) =>
  tagLibraryRepo.getTopTags(keyword, 8);

export const updateTagLibrary = (keyword: string, tags: string[]) =>
  tagLibraryRepo.updateTagLibrary(keyword, tags);
