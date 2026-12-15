/**
 * Partner intake and review. Reference__c is unique across the org.
 * Return only routing data, never member data, free-text notes or exception text.
 */
@RestResource(urlMapping='/claimdesk/v1/*')
global with sharing class ClaimDeskRest {
    private class InvalidInputException extends Exception {}

    private static final Set<String> INTAKE = new Set<String>{
        'reference', 'member', 'provider', 'service', 'amount', 'priority'
    };
    private static final Set<String> REVIEW = new Set<String>{
        'nextStatus', 'note', 'expectedVersion'
    };

    @HttpPost
    global static void createClaim() {
        dispatch('POST');
    }

    @HttpGet
    global static void readClaim() {
        dispatch('GET');
    }

    @HttpPatch
    global static void reviewClaim() {
        dispatch('PATCH');
    }

    private static void dispatch(String verb) {
        RestRequest req = RestContext.request;
        RestResponse res = RestContext.response;
        res.addHeader('Content-Type', 'application/json;charset=UTF-8');
        res.addHeader('Cache-Control', 'no-store');

        String path = req.requestURI.substringBefore('?').substringAfter('/claimdesk/v1/');
        Boolean creating = verb == 'POST';
        if (creating ? !path.equals('claims') : !path.startsWith('claims/')) {
            fail(404, 'NOT_FOUND');
            return;
        }

        // Handled exceptions do not automatically roll back Salesforce DML.
        // Undo writes if the readback, access checks or serialization fail.
        Savepoint checkpoint;
        try {
            Map<String, String> payload;
            if (verb != 'GET') {
                if (!hasJsonType(req)) {
                    fail(415, 'JSON_REQUIRED');
                    return;
                }
                if (req.requestBody != null && req.requestBody.size() > 8192) {
                    fail(413, 'TOO_LARGE');
                    return;
                }
                payload = parse(req.requestBody, creating ? INTAKE : REVIEW);
            }

            String refCode = creating ? payload.get('reference') : path.substringAfter('claims/');
            if (!Pattern.matches('[A-Za-z0-9][A-Za-z0-9_-]{0,63}', refCode)) {
                throw new InvalidInputException();
            }

            if (creating) {
                Claim__c recordToCreate = intakeClaim(payload);
                checkpoint = Database.setSavepoint();
                // The unique external ID rejects replays, even for concurrent callers.
                insert as user recordToCreate;
            }

            List<Claim__c> matches = [
                SELECT Id, Reference__c, Status__c, Version__c, Review_Due__c
                FROM Claim__c
                WHERE Reference__c = :refCode
                WITH USER_MODE
                LIMIT 1
            ];
            if (matches.isEmpty()) {
                fail(404, 'NOT_FOUND');
                return;
            }
            Claim__c result = matches[0];
            if (verb == 'PATCH') {
                checkpoint = Database.setSavepoint();
                result = ClaimDeskController.transition(
                    result.Id, payload.get('nextStatus'), payload.get('note'),
                    Integer.valueOf(payload.get('expectedVersion'))
                );
            }
            res.statusCode = creating ? 201 : 200;
            res.responseBody = Blob.valueOf(JSON.serialize(new Map<String, Object>{
                'reference' => result.Reference__c,
                'status' => result.Status__c,
                'version' => result.Version__c.intValue(),
                'reviewDue' => result.Review_Due__c
            }));
        } catch (InvalidInputException ex) {
            fail(400, 'INVALID_INPUT');
        } catch (AuraHandledException ex) {
            String code = ex.getMessage().substringBefore(':');
            if (code == 'CONFLICT') {
                fail(409, 'CONFLICT');
            } else if (code == 'FORBIDDEN') {
                fail(403, 'FORBIDDEN');
            } else if (code == 'NOT_FOUND') {
                fail(404, 'NOT_FOUND');
            } else if (code == 'INVALID') {
                fail(400, 'INVALID_REVIEW');
            } else {
                fail(500, 'INTERNAL_ERROR');
            }
        } catch (QueryException ex) {
            fail(403, 'FORBIDDEN');
        } catch (DmlException ex) {
            StatusCode code = ex.getDmlType(0);
            if (code == StatusCode.DUPLICATE_VALUE || code == StatusCode.UNABLE_TO_LOCK_ROW) {
                fail(409, 'CONFLICT');
            } else if (code == StatusCode.FIELD_CUSTOM_VALIDATION_EXCEPTION) {
                fail(400, 'INVALID_INPUT');
            } else if (code == StatusCode.INSUFFICIENT_ACCESS_OR_READONLY ||
                    code == StatusCode.INVALID_FIELD_FOR_INSERT_UPDATE ||
                    !Schema.sObjectType.Claim__c.isCreateable()) {
                fail(403, 'FORBIDDEN');
            } else {
                fail(500, 'INTERNAL_ERROR');
            }
        } catch (Exception ex) {
            fail(500, 'INTERNAL_ERROR');
        } finally {
            if (checkpoint != null) {
                if (res.statusCode >= 400) {
                    Database.rollback(checkpoint);
                }
                Database.releaseSavepoint(checkpoint);
            }
        }
    }

    private static Boolean hasJsonType(RestRequest req) {
        for (String key : req.headers.keySet()) {
            if (key.equalsIgnoreCase('Content-Type')) {
                return req.headers.get(key).substringBefore(';').trim().equalsIgnoreCase('application/json');
            }
        }
        return false;
    }

    // Reading a flat object token by token rejects duplicate keys, implicit type
    // coercion, nested data and arbitrary Salesforce fields before DML.
    private static Map<String, String> parse(Blob rawBody, Set<String> keys) {
        if (rawBody == null) {
            throw new InvalidInputException();
        }
        Map<String, String> values = new Map<String, String>();
        try {
            JSONParser parser = JSON.createParser(rawBody.toString());
            if (parser.nextToken() != JSONToken.START_OBJECT) {
                throw new InvalidInputException();
            }
            while (parser.nextToken() != JSONToken.END_OBJECT) {
                if (parser.getCurrentToken() != JSONToken.FIELD_NAME) {
                    throw new InvalidInputException();
                }
                String key = parser.getText();
                if (!keys.contains(key) || values.containsKey(key)) {
                    throw new InvalidInputException();
                }
                JSONToken kind = parser.nextToken();
                String value = parser.getText();
                if (key == 'amount') {
                    if ((kind != JSONToken.VALUE_NUMBER_INT && kind != JSONToken.VALUE_NUMBER_FLOAT)
                            || !Pattern.matches('[0-9]{1,14}([.][0-9]{1,2})?', value)) {
                        throw new InvalidInputException();
                    }
                } else if (key == 'expectedVersion') {
                    if (kind != JSONToken.VALUE_NUMBER_INT || !Pattern.matches('[0-9]{1,9}', value)) {
                        throw new InvalidInputException();
                    }
                } else if (kind != JSONToken.VALUE_STRING || String.isBlank(value)) {
                    throw new InvalidInputException();
                }
                values.put(key, value);
            }
            if (parser.nextToken() != null || values.size() != keys.size()) {
                throw new InvalidInputException();
            }
        } catch (JSONException ex) {
            throw new InvalidInputException();
        } catch (StringException ex) {
            throw new InvalidInputException();
        }
        return values;
    }

    private static Claim__c intakeClaim(Map<String, String> payload) {
        Decimal amount = Decimal.valueOf(payload.get('amount'));
        String priority = payload.get('priority');
        if (amount <= 0 || !(priority.equals('High') || priority.equals('Standard'))
                || payload.get('member').length() > 100 || payload.get('provider').length() > 100
                || payload.get('service').length() > 100) {
            throw new InvalidInputException();
        }
        return new Claim__c(
            Reference__c = payload.get('reference'),
            Member__c = payload.get('member').trim(),
            Provider__c = payload.get('provider').trim(),
            Service__c = payload.get('service').trim(),
            Amount__c = amount,
            Priority__c = priority
        );
    }

    private static void fail(Integer status, String code) {
        RestContext.response.statusCode = status;
        RestContext.response.responseBody = Blob.valueOf(JSON.serialize(
            new Map<String, String>{'error' => code}
        ));
    }
}
