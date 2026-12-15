/** Shared workflow rules. Triggers enforce these rules for every write path. */
public with sharing class ClaimDeskPolicy {
    private static final Map<String, Set<String>> ALLOWED = new Map<String, Set<String>>{
        'New' => new Set<String>{ 'In Review' },
        'In Review' => new Set<String>{ 'Needs Information', 'Resolved' },
        'Needs Information' => new Set<String>{ 'In Review' },
        'Resolved' => new Set<String>{ 'In Review' }
    };
    private static Boolean recording = false;

    public static String transitionError(String currentStatus, String nextStatus, String note) {
        Set<String> choices = ALLOWED.get(currentStatus);
        if (choices == null || !choices.contains(nextStatus)) {
            return 'Choose a valid next status.';
        }
        if (String.isBlank(note) || note.trim().length() < 10 || note.trim().length() > 500) {
            return 'Enter a new review note of 10 to 500 characters.';
        }
        return null;
    }

    public static void prepare(List<Claim__c> claims, Map<Id, Claim__c> oldById) {
        List<Claim_Review__c> reviews = new List<Claim_Review__c>();
        for (Claim__c row : claims) {
            if (String.isBlank(row.Reference__c) || String.isBlank(row.Member__c) ||
                String.isBlank(row.Provider__c) || String.isBlank(row.Service__c) ||
                row.Amount__c == null || row.Amount__c <= 0 ||
                !('Standard'.equals(row.Priority__c) || 'High'.equals(row.Priority__c))) {
                row.addError('Supply a reference, member, provider, service, positive amount and valid priority.');
                continue;
            }
            if (oldById == null) {
                if (row.Status__c == null) {
                    row.Status__c = 'New';
                }
                if (!'New'.equals(row.Status__c) || !String.isBlank(row.Review_Note__c) ||
                    (row.Version__c != null && row.Version__c != 0)) {
                    row.addError('Create a New claim at version zero without a review note.');
                }
                row.Version__c = 0;
                row.Review_Note__c = null;
                continue;
            }

            Claim__c prior = oldById.get(row.Id);
            if (!row.Reference__c.equals(prior.Reference__c)) {
                row.addError('The external claim reference cannot be changed.');
                continue;
            }
            if (row.Version__c != prior.Version__c) {
                row.addError('Version is managed by ClaimDesk.');
                continue;
            }
            // Even a non-status edit can change facts relevant to a reviewer.
            row.Version__c = prior.Version__c + 1;
            if (prior.Status__c.equals(row.Status__c)) {
                if (!String.isBlank(row.Review_Note__c)) {
                    row.addError('A review note requires a status change.');
                }
                row.Review_Note__c = null;
                continue;
            }

            String issue = transitionError(prior.Status__c, row.Status__c, row.Review_Note__c);
            if (issue != null) {
                row.addError(issue);
                continue;
            }
            reviews.add(new Claim_Review__c(
                Claim__c = row.Id, From_Status__c = prior.Status__c,
                To_Status__c = row.Status__c, Note__c = row.Review_Note__c.trim(),
                Version__c = row.Version__c
            ));
            // Consume the submitted note. A future status edit needs a fresh note.
            row.Review_Note__c = null;
        }
        if (!reviews.isEmpty()) {
            // The parent already exists in before-update. These inserts share
            // its transaction and roll back if any later validation fails.
            // Elevated writes are restricted to the server-generated audit rows.
            recording = true;
            try {
                insert as system reviews;
            } finally {
                recording = false;
            }
        }
    }

    public static void guardHistory(List<Claim_Review__c> rows) {
        if (Trigger.isInsert && recording) {
            return;
        }
        for (Claim_Review__c row : rows) {
            row.addError('Review history is immutable and can only be added by ClaimDesk.');
        }
    }

    public static void preventCascade(Map<Id, Claim__c> oldById) {
        // Master-detail cascade deletes bypass the child's delete trigger.
        Set<Id> claimIds = oldById.keySet();
        for (Claim__c parent : [
            SELECT Id FROM Claim__c
            WHERE Id IN :claimIds AND Id IN (SELECT Claim__c FROM Claim_Review__c)
            WITH SYSTEM_MODE
        ]) {
            oldById.get(parent.Id).addError('A claim with review history cannot be deleted.');
        }
    }
}
