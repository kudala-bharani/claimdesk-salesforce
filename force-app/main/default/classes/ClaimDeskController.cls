/** A common, sharing-aware boundary for the review console and the REST adapter. */
public with sharing class ClaimDeskController {
    // Imperative reads: the refresh button must see changes made by other reviewers.
    @AuraEnabled
    public static List<Claim__c> listClaims() {
        try {
            return [
                SELECT Id, Name, Reference__c, Member__c, Provider__c, Service__c, Amount__c,
                       Priority__c, Status__c, Review_Note__c, Version__c, Review_Due__c,
                       CreatedDate, LastModifiedDate
                FROM Claim__c
                WITH USER_MODE
                ORDER BY CreatedDate DESC, Id DESC
                LIMIT 200
            ];
        } catch (QueryException denied) {
            throw failure('FORBIDDEN: The claims worklist is unavailable to this user.');
        }
    }

    @AuraEnabled
    public static List<Claim_Review__c> getHistory(Id claimId) {
        checkId(claimId);
        try {
            List<Claim__c> parents = [SELECT Id FROM Claim__c WHERE Id = :claimId WITH USER_MODE];
            if (parents.isEmpty()) {
                throw unavailable();
            }
            return [
                SELECT Id, Name, Claim__c, From_Status__c, To_Status__c, Note__c,
                       Version__c, CreatedDate, CreatedBy.Name
                FROM Claim_Review__c
                WHERE Claim__c = :claimId
                WITH USER_MODE
                ORDER BY Version__c DESC, Id DESC
                LIMIT 200
            ];
        } catch (QueryException denied) {
            throw failure('FORBIDDEN: Review history is unavailable to this user.');
        }
    }

    @AuraEnabled
    public static Claim__c transition(Id claimId, String nextStatus, String note, Integer expectedVersion) {
        checkId(claimId);
        if (expectedVersion == null || expectedVersion < 0) {
            throw failure('INVALID: Supply the version from the current claim.');
        }

        // Take the lock before comparing versions. A second reviewer cannot pass
        // the check while the first reviewer commits a change to the same row.
        List<Claim__c> rows;
        try {
            rows = [
                SELECT Id, Status__c, Version__c
                FROM Claim__c WHERE Id = :claimId
                WITH USER_MODE FOR UPDATE
            ];
        } catch (QueryException denied) {
            if (denied.getMessage().contains('UNABLE_TO_LOCK_ROW') ||
                denied.getMessage().contains('unable to obtain exclusive access')) {
                throw conflict();
            }
            throw failure('FORBIDDEN: The claim cannot be opened for review.');
        }
        if (rows.isEmpty()) {
            throw unavailable();
        }
        if (rows[0].Version__c != expectedVersion) {
            throw conflict();
        }
        String issue = ClaimDeskPolicy.transitionError(rows[0].Status__c, nextStatus, note);
        if (issue != null) {
            throw failure('INVALID: ' + issue);
        }

        // A sparse patch avoids resubmitting read-only fields. A savepoint also
        // covers a failed post-write read if a REST caller handles our exception.
        Claim__c patch = new Claim__c(
            Id = claimId, Status__c = nextStatus, Review_Note__c = note.trim()
        );
        Savepoint guard = Database.setSavepoint();
        try {
            update as user patch;
            return [
                SELECT Id, Name, Reference__c, Member__c, Provider__c, Service__c, Amount__c,
                       Priority__c, Status__c, Review_Note__c, Version__c, Review_Due__c,
                       CreatedDate, LastModifiedDate
                FROM Claim__c WHERE Id = :claimId WITH USER_MODE
            ];
        } catch (DmlException rejected) {
            Database.rollback(guard);
            StatusCode reason = rejected.getDmlType(0);
            if (reason == StatusCode.UNABLE_TO_LOCK_ROW) {
                throw conflict();
            }
            if (reason == StatusCode.FIELD_CUSTOM_VALIDATION_EXCEPTION) {
                throw failure('INVALID: The review did not meet the claim validation rules.');
            }
            throw failure('FORBIDDEN: Unable to save this review. Check your edit permissions.');
        } catch (QueryException denied) {
            Database.rollback(guard);
            throw failure('FORBIDDEN: The updated claim is unavailable. No changes were saved.');
        } finally {
            Database.releaseSavepoint(guard);
        }
    }

    private static void checkId(Id claimId) {
        if (claimId == null || claimId.getSObjectType() != Claim__c.SObjectType) {
            throw failure('INVALID: Supply a claim ID.');
        }
    }

    private static AuraHandledException unavailable() {
        // Do not distinguish missing records from records hidden by sharing.
        return failure('NOT_FOUND: Claim unavailable.');
    }

    private static AuraHandledException conflict() {
        return failure('CONFLICT: This claim changed. Refresh before saving again.');
    }

    private static AuraHandledException failure(String message) {
        AuraHandledException error = new AuraHandledException(message);
        // The constructor sets the Lightning response. setMessage provides the
        // identical safe text for Apex callers including the REST adapter.
        error.setMessage(message);
        return error;
    }
}
