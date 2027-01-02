
import dev.openfga.sdk.api.client.model.ClientBatchCheckItem;
import dev.openfga.sdk.api.client.model.ClientCheckRequest;
import dev.openfga.sdk.api.client.model.ClientListObjectsRequest;
import dev.openfga.sdk.api.client.model.ClientRelationshipCondition;
import dev.openfga.sdk.api.client.model.ClientTupleKey;
import dev.openfga.sdk.api.client.model.ClientTupleKeyWithoutCondition;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Function;

/** Builds requests for the OpenFGA SDK. */
public final class $CLASS {
    private $CLASS() {}

    /** Anything that can be the user of a check. Its string form is what OpenFGA uses. */
    public interface Subject {}

    /** Everyone with a relation to an object. */
    public abstract static class Relation implements Subject {
        private final String object;
        private final String relation;

        private Relation(Subject object, String relation) {
            this.object = object.toString();
            this.relation = relation;
        }

        /** The name of the relation, for requests that you write yourself. */
        public final String relation() {
            return relation;
        }

        /** Asks whether a user has this relation. Conditions that it depends on can need parameters. */
        public final ClientCheckRequest check(Subject user, Parameters... context) {
            return new ClientCheckRequest()
                    .user(user.toString())
                    .relation(relation)
                    ._object(object)
                    .context(merge(context));
        }

        final ClientTupleKey newTuple(Subject user) {
            return new ClientTupleKey().user(user.toString()).relation(relation)._object(object);
        }

        final ClientTupleKey newTuple(Subject user, Condition condition) {
            return newTuple(user)
                    .condition(new ClientRelationshipCondition().name(condition.name()).context(condition.context()));
        }

        final ClientTupleKeyWithoutCondition newDelete(Subject user) {
            return new ClientTupleKeyWithoutCondition().user(user.toString()).relation(relation)._object(object);
        }

        @Override
        public final boolean equals(Object other) {
            return other instanceof Relation && toString().equals(other.toString());
        }

        @Override
        public final int hashCode() {
            return toString().hashCode();
        }

        @Override
        public final String toString() {
            return object + "#" + relation;
        }
    }

    /** A condition of a tuple. */
    public interface Condition {
        /** The name of the condition in the model. */
        String name();

        /** The parameters that are set, for the context of a request. */
        Map<String, Object> context();
    }

    /** Parameters of a condition in the model. */
    public interface Parameters extends Condition {}

    /** Turns a check into an item for a batch check. Each item needs its own ID. */
    public static ClientBatchCheckItem batchCheckItem(String correlationId, ClientCheckRequest check) {
        return new ClientBatchCheckItem()
                .correlationId(correlationId)
                .user(check.getUser())
                .relation(check.getRelation())
                ._object(check.getObject())
                .contextualTuples(check.getContextualTuples())
                .context(check.getContext());
    }

    private static ClientListObjectsRequest newList(String type, String relation, Subject user, Parameters... context) {
        return new ClientListObjectsRequest()
                .user(user.toString())
                .relation(relation)
                .type(type)
                .context(merge(context));
    }

    private static Map<String, Object> merge(Parameters... conditions) {
        if (conditions.length == 0) {
            return null;
        }
        Map<String, Object> context = new LinkedHashMap<>();
        for (Parameters condition : conditions) {
            context.putAll(condition.context());
        }
        return context;
    }

    private static Map<String, Object> with(Map<String, Object> context, String name, Object value) {
        Map<String, Object> copy = new LinkedHashMap<>(context);
        copy.put(name, Objects.requireNonNull(value, name));
        return copy;
    }

    private static <T> List<Object> listOf(Collection<T> values, Function<T, Object> convert) {
        return values.stream().map(convert).toList();
    }

    private static <T> Map<String, Object> mapOf(Map<String, T> values, Function<T, Object> convert) {
        Map<String, Object> converted = new LinkedHashMap<>();
        values.forEach((key, value) -> converted.put(key, convert.apply(value)));
        return Collections.unmodifiableMap(converted);
    }

    private static String duration(Duration value) {
        return value.toNanos() + "ns";
    }

    private static String parseId(String object, String type) {
        String id = object.startsWith(type + ":") ? object.substring(type.length() + 1) : "";
        if (id.equals("*") || !id.matches("[^:# \\x00-\\x1f\\x7f-\\x9f\\p{Cs}]+")) {
            throw new IllegalArgumentException("\"" + object + "\" is not a valid object of type " + type);
        }
        return id;
    }
