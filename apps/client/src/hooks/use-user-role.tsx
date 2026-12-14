import { useAtom } from "jotai";
import { UserRole } from "@/lib/types.ts";
import { currentUserAtom } from "@/features/user/atoms/current-user-atom.ts";

export const useUserRole = () => {
  const [currentUser] = useAtom(currentUserAtom);

  const isAdmin =
    currentUser?.user?.role === UserRole.ADMIN ||
    currentUser?.user?.role === UserRole.OWNER;

  const isOwner = currentUser?.user?.role === UserRole.OWNER;

  const isMember = currentUser?.user?.role === UserRole.MEMBER;

  const canCreateSpaces =
    isAdmin ||
    (isMember &&
      currentUser?.workspace?.settings?.membersCanCreateSpaces === true);

  return { isAdmin, isOwner, isMember, canCreateSpaces };
};

export default useUserRole;
