-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "authorizedScopes" TEXT[] DEFAULT ARRAY[]::TEXT[];
