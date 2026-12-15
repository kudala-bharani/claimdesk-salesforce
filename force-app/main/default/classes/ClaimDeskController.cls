/** A common, sharing-aware boundary for the review console and the REST adapter. */
public with sharing class ClaimDeskController {
    private static final Integer PAGE_SIZE = 6;

    @AuraEnabled
    public static Map<String, String> verifyPolicy(Id claimId) {
        return ClaimDeskCoverage.verify(claimId);
    }

    // Refresh always goes to Salesforce. Only these fixed expressions enter
    // the SOQL strings. Dynamic values are parameters, including cursor keys.
    @AuraEnabled
    public static Map<String, Object> listClaims(
        String search, String status, Boolean highOnly, Boolean escalatedOnly,
        String cursor, List<Id> draftIds
    ) {
        Map<String, Integer> counts = new Map<String, Integer>{
            'All' => 0, 'New' => 0, 'In Review' => 0, 'Needs Information' => 0, 'Resolved' => 0
        };
        if (!String.isBlank(status) && !counts.containsKey(status)) {
            throw failure('INVALID: Choose a known status.');
        }

        Map<String, Object> binds = new Map<String, Object>();
        List<String> conditions = new List<String>();
        if (!String.isBlank(search)) {
            // A member name containing an underscore or percent is a literal search.
            String term = search.trim().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_');
            binds.put('pattern', '%' + term + '%');
            conditions.add('(Name LIKE :pattern OR Reference__c LIKE :pattern OR Member__c LIKE :pattern' +
                           ' OR Provider__c LIKE :pattern OR Service__c LIKE :pattern)');
        }
        if (highOnly == true) {
            binds.put('priority', 'High');
            conditions.add('Priority__c = :priority');
        }
        if (escalatedOnly == true) {
            conditions.add('Escalated__c = true');
        }

        try {
            // Tab counts apply all queue filters except the status tab and cursor.
            String totals = 'SELECT Status__c, COUNT(Id) qty FROM Claim__c' +
                            whereClause(conditions) + ' GROUP BY Status__c';
            for (SObject bucket : Database.queryWithBinds(totals, binds, AccessLevel.USER_MODE)) {
                Integer qty = (Integer) bucket.get('qty');
                counts.put((String) bucket.get('Status__c'), qty);
                counts.put('All', counts.get('All') + qty);
            }

            if (!String.isBlank(status) && status != 'All') {
                binds.put('selectedStatus', status);
                conditions.add('Status__c = :selectedStatus');
            }
            if (!String.isBlank(cursor)) {
                conditions.add(afterCursor(cursor, binds));
            }
            binds.put('fetchCount', PAGE_SIZE + 1);
            String worklist = 'SELECT Id, Name, Reference__c, Member__c, Provider__c, Service__c, Amount__c,' +
                              ' Priority__c, Status__c, Review_Note__c, Version__c, Review_Due__c,' +
                              ' Escalated__c, CreatedDate, LastModifiedDate FROM Claim__c' +
                              whereClause(conditions) +
                              ' ORDER BY Review_Due__c ASC NULLS LAST, Id ASC LIMIT :fetchCount';
            List<Claim__c> records = Database.queryWithBinds(worklist, binds, AccessLevel.USER_MODE);
            String nextCursor;
            if (records.size() > PAGE_SIZE) {
                records.remove(PAGE_SIZE);
                Claim__c lastRow = records[PAGE_SIZE - 1];
                String dueKey = lastRow.Review_Due__c == null ? '-' : String.valueOf(lastRow.Review_Due__c);
                nextCursor = EncodingUtil.base64Encode(Blob.valueOf(dueKey + ':' + lastRow.Id));
            }

            // Reconcile every draft, even if its row moved to a different tab
            // or page. Missing keys also cover records no longer shared with us.
            Map<String, Integer> versions = new Map<String, Integer>();
            if (draftIds != null && !draftIds.isEmpty()) {
                for (Claim__c draft : [
                    SELECT Id, Version__c FROM Claim__c WHERE Id IN :draftIds WITH USER_MODE
                ]) {
                    versions.put(String.valueOf(draft.Id), draft.Version__c.intValue());
                }
            }
            return new Map<String, Object>{
                'records' => records, 'nextCursor' => nextCursor,
                'counts' => counts, 'draftVersions' => versions
            };
        } catch (QueryException denied) {
            throw failure('FORBIDDEN: The claims worklist is unavailable to this user.');
        }
    }

    private static String whereClause(List<String> conditions) {
        return conditions.isEmpty() ? '' : ' WHERE ' + String.join(conditions, ' AND ');
    }

    // Repeat the lexicographic sort key in the predicate. A removed anchor
    // record does not break navigation. Undated claims follow all dated claims.
    private static String afterCursor(String token, Map<String, Object> binds) {
        try {
            if (token.length() > 64) {
                throw failure('INVALID: Cursor too long.');
            }
            List<String> parts = EncodingUtil.base64Decode(token).toString().split(':');
            if (parts.size() != 2) {
                throw failure('INVALID: Bad cursor shape.');
            }
            Id anchorId = Id.valueOf(parts[1]);
            checkId(anchorId);
            binds.put('anchorId', anchorId);
            if (parts[0] == '-') {
                return '(Review_Due__c = null AND Id > :anchorId)';
            }
            binds.put('anchorDue', Date.valueOf(parts[0]));
            return '(Review_Due__c > :anchorDue OR (Review_Due__c = :anchorDue AND Id > :anchorId)' +
                   ' OR Review_Due__c = null)';
        } catch (Exception invalidCursor) {
            throw failure('INVALID: Refresh the worklist to restart pagination.');
        }
    }

    // Metrics are deliberately independent of the worklist's filters and page.
    @AuraEnabled
    public static Map<String, Integer> getStats() {
        try {
            return new Map<String, Integer>{
                'open' => [SELECT COUNT() FROM Claim__c WHERE Status__c != 'Resolved' WITH USER_MODE],
                'overdue' => [SELECT COUNT() FROM Claim__c WHERE Status__c != 'Resolved'
                              AND Review_Due__c < TODAY WITH USER_MODE],
                'escalated' => [SELECT COUNT() FROM Claim__c WHERE Status__c != 'Resolved'
                                AND Escalated__c = true WITH USER_MODE],
                'resolved' => [SELECT COUNT() FROM Claim__c WHERE Status__c = 'Resolved' WITH USER_MODE]
            };
        } catch (QueryException denied) {
            throw failure('FORBIDDEN: Claim totals are unavailable to this user.');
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
                       Escalated__c, CreatedDate, LastModifiedDate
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
