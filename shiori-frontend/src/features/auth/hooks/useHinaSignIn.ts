import { useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import API from "../../../services/api";
import { PluginContext } from "../../../plugin/PluginContext";

/**
 * Whether this server offers "Sign in with Hina" (standalone only, and only when configured). False until the server has
 * said so, and always false inside Hina, where the host signs the person in.
 */
export const useHinaSignIn = () => {
  const hosted = useContext(PluginContext).connect === "link";
  const { data } = useQuery({
    queryKey: ["auth", "providers"],
    queryFn: async () => (await API.get<{ hina?: boolean }>("/auth/providers")).data,
    enabled: !hosted,
    staleTime: Infinity,
    retry: false,
  });
  return !hosted && data?.hina === true;
};
