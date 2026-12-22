import { useState } from "react";
import axios from "axios";
import Button from "../../../shared/ui/components/Button";
import Notice from "../../../shared/ui/components/Notice";

/**
 * After "Continue with Hina" found no Shiori account. Nothing is created until the person asks: someone who already has
 * an account signs in the old way and links Hina from Settings.
 */
const NewHinaAccount = ({ create }: { create: () => Promise<void> }) => {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();

  const onClick = async () => {
    setCreating(true);
    setError(undefined);
    try {
      await create();
    } catch (err) {
      const message = axios.isAxiosError(err) ? (err.response?.data as { message?: unknown } | undefined)?.message : undefined;
      setError(typeof message === "string" ? message : "Could not create the account. Try again.");
      setCreating(false);
    }
  };

  return (
    <Notice tone="info" className="mb-5" title="No Shiori account uses this Hina account yet">
      <p>Already have one? Sign in below, then link Hina from Settings.</p>
      {error && <p className="mt-2 text-danger">{error}</p>}
      <Button size="sm" variant="secondary" className="mt-3" loading={creating} onClick={onClick}>
        {creating ? "Creating account" : "Create a new account"}
      </Button>
    </Notice>
  );
};

export default NewHinaAccount;
