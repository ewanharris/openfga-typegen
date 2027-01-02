#nullable enable
#pragma warning disable CS1591 // missing comments

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using OpenFga.Sdk.Client.Model;
using OpenFga.Sdk.Model;

namespace $NAMESPACE;

/// <summary>Builds requests for the OpenFGA SDK.</summary>
public static class $CLASS
{
    /// <summary>Anything that can be the user of a check. Its string form is what OpenFGA uses.</summary>
    public abstract class Subject : IEquatable<Subject>
    {
        private readonly string value;

        private protected Subject(string value) => this.value = value;

        public bool Equals(Subject? other) => other is not null && other.GetType() == GetType() && other.value == value;

        public sealed override bool Equals(object? obj) => Equals(obj as Subject);

        public sealed override int GetHashCode() => value.GetHashCode();

        public sealed override string ToString() => value;
    }

    /// <summary>Everyone with a relation to an object.</summary>
    public abstract class Userset : Subject
    {
        private readonly string target;

        private protected Userset(Subject target, string relation)
            : base($"{target}#{relation}")
        {
            this.target = target.ToString();
            Relation = relation;
        }

        /// <summary>The name of the relation, for requests that you write yourself.</summary>
        public string Relation { get; }

        /// <summary>Asks whether a user has this relation. Conditions that it depends on can need parameters.</summary>
        public ClientCheckRequest Check(Subject user, params Parameters[] context) =>
            new() { User = user.ToString(), Relation = Relation, Object = target, Context = merge(context) };

        private protected ClientTupleKey newTuple(Subject user) =>
            new() { User = user.ToString(), Relation = Relation, Object = target };

        // Fails if the condition is null. Without it, the tuple would give access for good.
        private protected ClientTupleKey newTuple(Subject user, Condition condition)
        {
            var tuple = newTuple(user);
            tuple.Condition = new RelationshipCondition
            {
                Name = notNull(condition).name,
                Context = condition.ToContext(),
            };
            return tuple;
        }

        private protected ClientTupleKeyWithoutCondition newDelete(Subject user) =>
            new() { User = user.ToString(), Relation = Relation, Object = target };
    }

    /// <summary>A condition of a tuple.</summary>
    public abstract class Condition
    {
        internal abstract string name { get; }

        /// <summary>The parameters that are set, for the context of a request.</summary>
        public abstract Dictionary<string, object> ToContext();
    }

    /// <summary>Parameters of a condition in the model.</summary>
    public abstract class Parameters : Condition
    {
    }

    /// <summary>Turns a check into an item for a batch check. Each item needs its own ID.</summary>
    public static ClientBatchCheckItem BatchCheckItem(string correlationId, ClientCheckRequest check) =>
        new()
        {
            CorrelationId = correlationId,
            User = check.User,
            Relation = check.Relation,
            Object = check.Object,
            ContextualTuples = check.ContextualTuples is null
                ? null
                : new ContextualTupleKeys
                {
                    TupleKeys = check.ContextualTuples.ConvertAll(t => new TupleKey
                    {
                        User = t.User,
                        Relation = t.Relation,
                        Object = t.Object,
                        Condition = t.Condition,
                    }),
                },
            Context = check.Context,
        };

    private static ClientListObjectsRequest newList(string type, string relation, Subject user, Parameters[] context) =>
        new() { User = user.ToString(), Relation = relation, Type = type, Context = merge(context) };

    private static Dictionary<string, object>? merge(Parameters[] conditions)
    {
        if (conditions.Length == 0)
        {
            return null;
        }

        var context = new Dictionary<string, object>();
        foreach (var condition in conditions)
        {
            foreach (var (key, value) in condition.ToContext())
            {
                context[key] = value;
            }
        }

        return context;
    }

    private static T notNull<T>(T value)
    {
        ArgumentNullException.ThrowIfNull(value);
        return value;
    }

    private static string timestamp(DateTimeOffset value) => value.ToString("O", CultureInfo.InvariantCulture);

    // A tick is 100 nanoseconds.
    private static string duration(TimeSpan value) => value.Ticks.ToString(CultureInfo.InvariantCulture) + "00ns";

    private static string integer(IFormattable value) => value.ToString(null, CultureInfo.InvariantCulture);

    private static string parseId(string value, string type)
    {
        var id = value.StartsWith(type + ":", StringComparison.Ordinal) ? value[(type.Length + 1)..] : "";
        if (id == "*" || !Regex.IsMatch(id, @"\A(?:[^:# \x00-\x1f\x7f-\x9f\ud800-\udfff]|[\ud800-\udbff][\udc00-\udfff])+\z"))
        {
            throw new FormatException($"\"{value}\" is not a valid object of type {type}");
        }

        return id;
    }
