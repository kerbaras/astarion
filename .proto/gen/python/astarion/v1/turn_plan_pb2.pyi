from google.protobuf import struct_pb2 as _struct_pb2
from google.protobuf.internal import containers as _containers
from google.protobuf import descriptor as _descriptor
from google.protobuf import message as _message
from collections.abc import Iterable as _Iterable, Mapping as _Mapping
from typing import ClassVar as _ClassVar, Optional as _Optional, Union as _Union

DESCRIPTOR: _descriptor.FileDescriptor

class TurnPlanDraft(_message.Message):
    __slots__ = ()
    INTENTS_FIELD_NUMBER: _ClassVar[int]
    DISPOSITIONS_FIELD_NUMBER: _ClassVar[int]
    REPLY_ANSWERS_FIELD_NUMBER: _ClassVar[int]
    DECLARATIONS_FIELD_NUMBER: _ClassVar[int]
    CLARIFICATION_FIELD_NUMBER: _ClassVar[int]
    DECISION_FIELD_NUMBER: _ClassVar[int]
    CONSUMED_INPUT_IDS_FIELD_NUMBER: _ClassVar[int]
    FRUSTRATED_FIELD_NUMBER: _ClassVar[int]
    SCENE_CHANGES_FIELD_NUMBER: _ClassVar[int]
    ENTITY_MOVES_FIELD_NUMBER: _ClassVar[int]
    TABLE_ACTIONS_FIELD_NUMBER: _ClassVar[int]
    SHOW_ASSET_ID_FIELD_NUMBER: _ClassVar[int]
    NARRATOR_CUE_FIELD_NUMBER: _ClassVar[int]
    SPAWNS_FIELD_NUMBER: _ClassVar[int]
    SUBSCRIPTIONS_FIELD_NUMBER: _ClassVar[int]
    PLACES_FIELD_NUMBER: _ClassVar[int]
    intents: _containers.RepeatedCompositeFieldContainer[TurnPlanIntent]
    dispositions: _containers.RepeatedCompositeFieldContainer[DraftDisposition]
    reply_answers: _containers.RepeatedCompositeFieldContainer[DraftReplyAnswer]
    declarations: _containers.RepeatedCompositeFieldContainer[Declaration]
    clarification: ClarificationDraft
    decision: str
    consumed_input_ids: _containers.RepeatedScalarFieldContainer[str]
    frustrated: bool
    scene_changes: _containers.RepeatedCompositeFieldContainer[SceneChange]
    entity_moves: _containers.RepeatedCompositeFieldContainer[EntityMove]
    table_actions: TableActions
    show_asset_id: str
    narrator_cue: NarratorCue
    spawns: _containers.RepeatedCompositeFieldContainer[Spawn]
    subscriptions: _containers.RepeatedCompositeFieldContainer[Subscription]
    places: _containers.RepeatedCompositeFieldContainer[Place]
    def __init__(self, intents: _Optional[_Iterable[_Union[TurnPlanIntent, _Mapping]]] = ..., dispositions: _Optional[_Iterable[_Union[DraftDisposition, _Mapping]]] = ..., reply_answers: _Optional[_Iterable[_Union[DraftReplyAnswer, _Mapping]]] = ..., declarations: _Optional[_Iterable[_Union[Declaration, _Mapping]]] = ..., clarification: _Optional[_Union[ClarificationDraft, _Mapping]] = ..., decision: _Optional[str] = ..., consumed_input_ids: _Optional[_Iterable[str]] = ..., frustrated: _Optional[bool] = ..., scene_changes: _Optional[_Iterable[_Union[SceneChange, _Mapping]]] = ..., entity_moves: _Optional[_Iterable[_Union[EntityMove, _Mapping]]] = ..., table_actions: _Optional[_Union[TableActions, _Mapping]] = ..., show_asset_id: _Optional[str] = ..., narrator_cue: _Optional[_Union[NarratorCue, _Mapping]] = ..., spawns: _Optional[_Iterable[_Union[Spawn, _Mapping]]] = ..., subscriptions: _Optional[_Iterable[_Union[Subscription, _Mapping]]] = ..., places: _Optional[_Iterable[_Union[Place, _Mapping]]] = ...) -> None: ...

class TurnPlan(_message.Message):
    __slots__ = ()
    RUN_ID_FIELD_NUMBER: _ClassVar[int]
    TURN_FIELD_NUMBER: _ClassVar[int]
    SEQUENCE_FIELD_NUMBER: _ClassVar[int]
    INPUTS_FIELD_NUMBER: _ClassVar[int]
    INTENTS_FIELD_NUMBER: _ClassVar[int]
    DISPOSITIONS_FIELD_NUMBER: _ClassVar[int]
    MESSAGE_REPLIES_FIELD_NUMBER: _ClassVar[int]
    REPLY_ANSWERS_FIELD_NUMBER: _ClassVar[int]
    HELD_DEPARTURES_FIELD_NUMBER: _ClassVar[int]
    STAY_VETOES_FIELD_NUMBER: _ClassVar[int]
    CLARIFICATION_FIELD_NUMBER: _ClassVar[int]
    DECISION_FIELD_NUMBER: _ClassVar[int]
    CONSUMED_INPUT_IDS_FIELD_NUMBER: _ClassVar[int]
    FRUSTRATED_FIELD_NUMBER: _ClassVar[int]
    SCENE_CHANGES_FIELD_NUMBER: _ClassVar[int]
    ENTITY_MOVES_FIELD_NUMBER: _ClassVar[int]
    TABLE_ACTIONS_FIELD_NUMBER: _ClassVar[int]
    SHOW_ASSET_ID_FIELD_NUMBER: _ClassVar[int]
    NARRATOR_CUE_FIELD_NUMBER: _ClassVar[int]
    SPAWNS_FIELD_NUMBER: _ClassVar[int]
    SUBSCRIPTIONS_FIELD_NUMBER: _ClassVar[int]
    PLACES_FIELD_NUMBER: _ClassVar[int]
    run_id: str
    turn: int
    sequence: int
    inputs: _containers.RepeatedCompositeFieldContainer[PlanInput]
    intents: _containers.RepeatedCompositeFieldContainer[TurnPlanIntent]
    dispositions: _containers.RepeatedCompositeFieldContainer[Disposition]
    message_replies: _containers.RepeatedCompositeFieldContainer[MessageReply]
    reply_answers: _containers.RepeatedCompositeFieldContainer[ReplyAnswer]
    held_departures: _containers.RepeatedCompositeFieldContainer[HeldDeparture]
    stay_vetoes: _containers.RepeatedCompositeFieldContainer[StayVeto]
    clarification: Clarification
    decision: str
    consumed_input_ids: _containers.RepeatedScalarFieldContainer[str]
    frustrated: bool
    scene_changes: _containers.RepeatedCompositeFieldContainer[SceneChange]
    entity_moves: _containers.RepeatedCompositeFieldContainer[EntityMove]
    table_actions: TableActions
    show_asset_id: str
    narrator_cue: NarratorCue
    spawns: _containers.RepeatedCompositeFieldContainer[Spawn]
    subscriptions: _containers.RepeatedCompositeFieldContainer[Subscription]
    places: _containers.RepeatedCompositeFieldContainer[Place]
    def __init__(self, run_id: _Optional[str] = ..., turn: _Optional[int] = ..., sequence: _Optional[int] = ..., inputs: _Optional[_Iterable[_Union[PlanInput, _Mapping]]] = ..., intents: _Optional[_Iterable[_Union[TurnPlanIntent, _Mapping]]] = ..., dispositions: _Optional[_Iterable[_Union[Disposition, _Mapping]]] = ..., message_replies: _Optional[_Iterable[_Union[MessageReply, _Mapping]]] = ..., reply_answers: _Optional[_Iterable[_Union[ReplyAnswer, _Mapping]]] = ..., held_departures: _Optional[_Iterable[_Union[HeldDeparture, _Mapping]]] = ..., stay_vetoes: _Optional[_Iterable[_Union[StayVeto, _Mapping]]] = ..., clarification: _Optional[_Union[Clarification, _Mapping]] = ..., decision: _Optional[str] = ..., consumed_input_ids: _Optional[_Iterable[str]] = ..., frustrated: _Optional[bool] = ..., scene_changes: _Optional[_Iterable[_Union[SceneChange, _Mapping]]] = ..., entity_moves: _Optional[_Iterable[_Union[EntityMove, _Mapping]]] = ..., table_actions: _Optional[_Union[TableActions, _Mapping]] = ..., show_asset_id: _Optional[str] = ..., narrator_cue: _Optional[_Union[NarratorCue, _Mapping]] = ..., spawns: _Optional[_Iterable[_Union[Spawn, _Mapping]]] = ..., subscriptions: _Optional[_Iterable[_Union[Subscription, _Mapping]]] = ..., places: _Optional[_Iterable[_Union[Place, _Mapping]]] = ...) -> None: ...

class TurnPlanIntent(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    KIND_FIELD_NUMBER: _ClassVar[int]
    ACTOR_FIELD_NUMBER: _ClassVar[int]
    SPAN_FIELD_NUMBER: _ClassVar[int]
    DEPENDS_ON_FIELD_NUMBER: _ClassVar[int]
    FALLBACK_FOR_FIELD_NUMBER: _ClassVar[int]
    TARGET_ID_FIELD_NUMBER: _ClassVar[int]
    ABILITY_ID_FIELD_NUMBER: _ClassVar[int]
    ITEM_ID_FIELD_NUMBER: _ClassVar[int]
    WARE_ID_FIELD_NUMBER: _ClassVar[int]
    QUANTITY_FIELD_NUMBER: _ClassVar[int]
    JOB_ID_FIELD_NUMBER: _ClassVar[int]
    STEAL_FIELD_NUMBER: _ClassVar[int]
    FEATURE_ID_FIELD_NUMBER: _ClassVar[int]
    OBSERVATION_RESULT_FIELD_NUMBER: _ClassVar[int]
    REACH_FEATURE_ID_FIELD_NUMBER: _ClassVar[int]
    REACH_QUESTION_FIELD_NUMBER: _ClassVar[int]
    TRANSITION_ID_FIELD_NUMBER: _ClassVar[int]
    CHECK_ID_FIELD_NUMBER: _ClassVar[int]
    SYSTEM_ACTION_FIELD_NUMBER: _ClassVar[int]
    RECALL_ID_FIELD_NUMBER: _ClassVar[int]
    FINDING_REF_FIELD_NUMBER: _ClassVar[int]
    FINDING_FROM_INTENT_ID_FIELD_NUMBER: _ClassVar[int]
    INSPIRATION_FIELD_NUMBER: _ClassVar[int]
    SHIELD_UP_FIELD_NUMBER: _ClassVar[int]
    PARTICIPATION_FIELD_NUMBER: _ClassVar[int]
    SUPPORT_ACTION_FIELD_NUMBER: _ClassVar[int]
    HELPED_PLAYER_ID_FIELD_NUMBER: _ClassVar[int]
    NPC_ID_FIELD_NUMBER: _ClassVar[int]
    BODY_ACTION_FIELD_NUMBER: _ClassVar[int]
    ITEM_SPAN_FIELD_NUMBER: _ClassVar[int]
    DIALOGUE_KIND_FIELD_NUMBER: _ClassVar[int]
    CALLOUT_MODE_FIELD_NUMBER: _ClassVar[int]
    ANSWER_ID_FIELD_NUMBER: _ClassVar[int]
    CLUE_ID_FIELD_NUMBER: _ClassVar[int]
    FROM_ID_FIELD_NUMBER: _ClassVar[int]
    OPEN_PROP_FIELD_NUMBER: _ClassVar[int]
    OFFER_ID_FIELD_NUMBER: _ClassVar[int]
    ESCORT_FIELD_NUMBER: _ClassVar[int]
    ROUTE_ID_FIELD_NUMBER: _ClassVar[int]
    NAVIGATION_FIELD_NUMBER: _ClassVar[int]
    INTERMEDIATE_STOP_FIELD_NUMBER: _ClassVar[int]
    SHARED_DEPARTURE_FIELD_NUMBER: _ClassVar[int]
    DEPARTURE_CONDITION_FIELD_NUMBER: _ClassVar[int]
    EXIT_ID_FIELD_NUMBER: _ClassVar[int]
    CARRY_ID_FIELD_NUMBER: _ClassVar[int]
    DESTINATION_ID_FIELD_NUMBER: _ClassVar[int]
    ZONE_FIELD_NUMBER: _ClassVar[int]
    MOVE_ACTION_FIELD_NUMBER: _ClassVar[int]
    GESTURE_SPAN_FIELD_NUMBER: _ClassVar[int]
    REST_KIND_FIELD_NUMBER: _ClassVar[int]
    STAT_FIELD_NUMBER: _ClassVar[int]
    QUESTION_FIELD_NUMBER: _ClassVar[int]
    RULE_ANSWER_FIELD_NUMBER: _ClassVar[int]
    QUESTION_OUTCOME_FIELD_NUMBER: _ClassVar[int]
    STUNT_SOURCE_FIELD_NUMBER: _ClassVar[int]
    IMPROVISATION_FIELD_NUMBER: _ClassVar[int]
    INVOLVES_FIELD_NUMBER: _ClassVar[int]
    QUICK_LOOK_FIELD_NUMBER: _ClassVar[int]
    PROMISE_FIELD_NUMBER: _ClassVar[int]
    PROGRESS_QUERY_FIELD_NUMBER: _ClassVar[int]
    STEAL_ITEM_ID_FIELD_NUMBER: _ClassVar[int]
    id: str
    kind: str
    actor: str
    span: str
    depends_on: _containers.RepeatedScalarFieldContainer[str]
    fallback_for: FallbackRule
    target_id: str
    ability_id: str
    item_id: str
    ware_id: str
    quantity: int
    job_id: str
    steal: bool
    feature_id: str
    observation_result: str
    reach_feature_id: str
    reach_question: bool
    transition_id: str
    check_id: str
    system_action: SystemAction
    recall_id: str
    finding_ref: str
    finding_from_intent_id: str
    inspiration: bool
    shield_up: bool
    participation: str
    support_action: str
    helped_player_id: str
    npc_id: str
    body_action: str
    item_span: str
    dialogue_kind: str
    callout_mode: str
    answer_id: str
    clue_id: str
    from_id: str
    open_prop: bool
    offer_id: str
    escort: bool
    route_id: str
    navigation: Navigation
    intermediate_stop: bool
    shared_departure: bool
    departure_condition: _containers.RepeatedCompositeFieldContainer[DepartureCondition]
    exit_id: str
    carry_id: str
    destination_id: str
    zone: str
    move_action: str
    gesture_span: str
    rest_kind: str
    stat: str
    question: str
    rule_answer: RuleAnswer
    question_outcome: QuestionOutcome
    stunt_source: StuntSource
    improvisation: SceneImprovisation
    involves: _containers.RepeatedCompositeFieldContainer[Involvement]
    quick_look: bool
    promise: NpcPromise
    progress_query: bool
    steal_item_id: str
    def __init__(self, id: _Optional[str] = ..., kind: _Optional[str] = ..., actor: _Optional[str] = ..., span: _Optional[str] = ..., depends_on: _Optional[_Iterable[str]] = ..., fallback_for: _Optional[_Union[FallbackRule, _Mapping]] = ..., target_id: _Optional[str] = ..., ability_id: _Optional[str] = ..., item_id: _Optional[str] = ..., ware_id: _Optional[str] = ..., quantity: _Optional[int] = ..., job_id: _Optional[str] = ..., steal: _Optional[bool] = ..., feature_id: _Optional[str] = ..., observation_result: _Optional[str] = ..., reach_feature_id: _Optional[str] = ..., reach_question: _Optional[bool] = ..., transition_id: _Optional[str] = ..., check_id: _Optional[str] = ..., system_action: _Optional[_Union[SystemAction, _Mapping]] = ..., recall_id: _Optional[str] = ..., finding_ref: _Optional[str] = ..., finding_from_intent_id: _Optional[str] = ..., inspiration: _Optional[bool] = ..., shield_up: _Optional[bool] = ..., participation: _Optional[str] = ..., support_action: _Optional[str] = ..., helped_player_id: _Optional[str] = ..., npc_id: _Optional[str] = ..., body_action: _Optional[str] = ..., item_span: _Optional[str] = ..., dialogue_kind: _Optional[str] = ..., callout_mode: _Optional[str] = ..., answer_id: _Optional[str] = ..., clue_id: _Optional[str] = ..., from_id: _Optional[str] = ..., open_prop: _Optional[bool] = ..., offer_id: _Optional[str] = ..., escort: _Optional[bool] = ..., route_id: _Optional[str] = ..., navigation: _Optional[_Union[Navigation, _Mapping]] = ..., intermediate_stop: _Optional[bool] = ..., shared_departure: _Optional[bool] = ..., departure_condition: _Optional[_Iterable[_Union[DepartureCondition, _Mapping]]] = ..., exit_id: _Optional[str] = ..., carry_id: _Optional[str] = ..., destination_id: _Optional[str] = ..., zone: _Optional[str] = ..., move_action: _Optional[str] = ..., gesture_span: _Optional[str] = ..., rest_kind: _Optional[str] = ..., stat: _Optional[str] = ..., question: _Optional[str] = ..., rule_answer: _Optional[_Union[RuleAnswer, _Mapping]] = ..., question_outcome: _Optional[_Union[QuestionOutcome, _Mapping]] = ..., stunt_source: _Optional[_Union[StuntSource, _Mapping]] = ..., improvisation: _Optional[_Union[SceneImprovisation, _Mapping]] = ..., involves: _Optional[_Iterable[_Union[Involvement, _Mapping]]] = ..., quick_look: _Optional[bool] = ..., promise: _Optional[_Union[NpcPromise, _Mapping]] = ..., progress_query: _Optional[bool] = ..., steal_item_id: _Optional[str] = ...) -> None: ...

class NpcPromise(_message.Message):
    __slots__ = ()
    WHAT_FIELD_NUMBER: _ClassVar[int]
    CLUE_ID_FIELD_NUMBER: _ClassVar[int]
    FEATURE_ID_FIELD_NUMBER: _ClassVar[int]
    what: str
    clue_id: str
    feature_id: str
    def __init__(self, what: _Optional[str] = ..., clue_id: _Optional[str] = ..., feature_id: _Optional[str] = ...) -> None: ...

class FallbackRule(_message.Message):
    __slots__ = ()
    INTENT_ID_FIELD_NUMBER: _ClassVar[int]
    ON_REJECTION_FIELD_NUMBER: _ClassVar[int]
    intent_id: str
    on_rejection: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, intent_id: _Optional[str] = ..., on_rejection: _Optional[_Iterable[str]] = ...) -> None: ...

class SystemAction(_message.Message):
    __slots__ = ()
    ACTION_FIELD_NUMBER: _ClassVar[int]
    ARGS_FIELD_NUMBER: _ClassVar[int]
    action: str
    args: _struct_pb2.Struct
    def __init__(self, action: _Optional[str] = ..., args: _Optional[_Union[_struct_pb2.Struct, _Mapping]] = ...) -> None: ...

class Navigation(_message.Message):
    __slots__ = ()
    FROM_LOCATION_ID_FIELD_NUMBER: _ClassVar[int]
    CONNECTION_IDS_FIELD_NUMBER: _ClassVar[int]
    from_location_id: str
    connection_ids: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, from_location_id: _Optional[str] = ..., connection_ids: _Optional[_Iterable[str]] = ...) -> None: ...

class DepartureCondition(_message.Message):
    __slots__ = ()
    KIND_FIELD_NUMBER: _ClassVar[int]
    CLUE_ID_FIELD_NUMBER: _ClassVar[int]
    NPC_ID_FIELD_NUMBER: _ClassVar[int]
    ANSWER_ID_FIELD_NUMBER: _ClassVar[int]
    OFFER_ID_FIELD_NUMBER: _ClassVar[int]
    INTENT_ID_FIELD_NUMBER: _ClassVar[int]
    FEATURE_ID_FIELD_NUMBER: _ClassVar[int]
    STATE_FIELD_NUMBER: _ClassVar[int]
    kind: str
    clue_id: str
    npc_id: str
    answer_id: str
    offer_id: str
    intent_id: str
    feature_id: str
    state: str
    def __init__(self, kind: _Optional[str] = ..., clue_id: _Optional[str] = ..., npc_id: _Optional[str] = ..., answer_id: _Optional[str] = ..., offer_id: _Optional[str] = ..., intent_id: _Optional[str] = ..., feature_id: _Optional[str] = ..., state: _Optional[str] = ...) -> None: ...

class RuleAnswer(_message.Message):
    __slots__ = ()
    TEXT_FIELD_NUMBER: _ClassVar[int]
    CITATIONS_FIELD_NUMBER: _ClassVar[int]
    text: str
    citations: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, text: _Optional[str] = ..., citations: _Optional[_Iterable[str]] = ...) -> None: ...

class QuestionOutcome(_message.Message):
    __slots__ = ()
    STATUS_FIELD_NUMBER: _ClassVar[int]
    CONFIRMED_FIELD_NUMBER: _ClassVar[int]
    UNRESOLVED_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    VOICE_FIELD_NUMBER: _ClassVar[int]
    REPLY_FIELD_NUMBER: _ClassVar[int]
    DESCRIPTION_FIELD_NUMBER: _ClassVar[int]
    status: str
    confirmed: str
    unresolved: str
    reason: str
    voice: str
    reply: str
    description: str
    def __init__(self, status: _Optional[str] = ..., confirmed: _Optional[str] = ..., unresolved: _Optional[str] = ..., reason: _Optional[str] = ..., voice: _Optional[str] = ..., reply: _Optional[str] = ..., description: _Optional[str] = ...) -> None: ...

class StuntSource(_message.Message):
    __slots__ = ()
    KIND_FIELD_NUMBER: _ClassVar[int]
    ID_FIELD_NUMBER: _ClassVar[int]
    TRANSITION_ID_FIELD_NUMBER: _ClassVar[int]
    kind: str
    id: str
    transition_id: str
    def __init__(self, kind: _Optional[str] = ..., id: _Optional[str] = ..., transition_id: _Optional[str] = ...) -> None: ...

class SceneImprovisation(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    TARGET_FIELD_NUMBER: _ClassVar[int]
    RANGE_FIELD_NUMBER: _ClassVar[int]
    ROLL_FIELD_NUMBER: _ClassVar[int]
    STAT_FIELD_NUMBER: _ClassVar[int]
    DIFFICULTY_FIELD_NUMBER: _ClassVar[int]
    DAMAGE_FIELD_NUMBER: _ClassVar[int]
    HEALING_FIELD_NUMBER: _ClassVar[int]
    HEAL_SELF_FIELD_NUMBER: _ClassVar[int]
    CONDITION_FIELD_NUMBER: _ClassVar[int]
    SKILL_FIELD_NUMBER: _ClassVar[int]
    CONSUMED_ITEM_IDS_FIELD_NUMBER: _ClassVar[int]
    ON_FAILURE_FIELD_NUMBER: _ClassVar[int]
    FINDING_FIELD_NUMBER: _ClassVar[int]
    id: str
    name: str
    target: str
    range: str
    roll: str
    stat: str
    difficulty: str
    damage: str
    healing: str
    heal_self: bool
    condition: str
    skill: str
    consumed_item_ids: _containers.RepeatedScalarFieldContainer[str]
    on_failure: ImprovisationFailure
    finding: str
    def __init__(self, id: _Optional[str] = ..., name: _Optional[str] = ..., target: _Optional[str] = ..., range: _Optional[str] = ..., roll: _Optional[str] = ..., stat: _Optional[str] = ..., difficulty: _Optional[str] = ..., damage: _Optional[str] = ..., healing: _Optional[str] = ..., heal_self: _Optional[bool] = ..., condition: _Optional[str] = ..., skill: _Optional[str] = ..., consumed_item_ids: _Optional[_Iterable[str]] = ..., on_failure: _Optional[_Union[ImprovisationFailure, _Mapping]] = ..., finding: _Optional[str] = ...) -> None: ...

class ImprovisationFailure(_message.Message):
    __slots__ = ()
    COST_FIELD_NUMBER: _ClassVar[int]
    HARM_FIELD_NUMBER: _ClassVar[int]
    CONDITION_FIELD_NUMBER: _ClassVar[int]
    cost: str
    harm: str
    condition: str
    def __init__(self, cost: _Optional[str] = ..., harm: _Optional[str] = ..., condition: _Optional[str] = ...) -> None: ...

class Involvement(_message.Message):
    __slots__ = ()
    KIND_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    ID_FIELD_NUMBER: _ClassVar[int]
    kind: str
    name: str
    id: str
    def __init__(self, kind: _Optional[str] = ..., name: _Optional[str] = ..., id: _Optional[str] = ...) -> None: ...

class PlanInput(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    SEAT_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    CARRIED_OVER_FIELD_NUMBER: _ClassVar[int]
    id: str
    seat: str
    text: str
    carried_over: bool
    def __init__(self, id: _Optional[str] = ..., seat: _Optional[str] = ..., text: _Optional[str] = ..., carried_over: _Optional[bool] = ...) -> None: ...

class DraftDisposition(_message.Message):
    __slots__ = ()
    SPAN_FIELD_NUMBER: _ClassVar[int]
    STATUS_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    INPUT_FIELD_NUMBER: _ClassVar[int]
    span: str
    status: str
    reason: str
    input: int
    def __init__(self, span: _Optional[str] = ..., status: _Optional[str] = ..., reason: _Optional[str] = ..., input: _Optional[int] = ...) -> None: ...

class Disposition(_message.Message):
    __slots__ = ()
    SPAN_FIELD_NUMBER: _ClassVar[int]
    STATUS_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    SEAT_FIELD_NUMBER: _ClassVar[int]
    span: str
    status: str
    reason: str
    seat: str
    def __init__(self, span: _Optional[str] = ..., status: _Optional[str] = ..., reason: _Optional[str] = ..., seat: _Optional[str] = ...) -> None: ...

class DraftReplyAnswer(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    SPAN_FIELD_NUMBER: _ClassVar[int]
    ANSWER_FIELD_NUMBER: _ClassVar[int]
    id: str
    span: str
    answer: str
    def __init__(self, id: _Optional[str] = ..., span: _Optional[str] = ..., answer: _Optional[str] = ...) -> None: ...

class ReplyAnswer(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    MESSAGE_ID_FIELD_NUMBER: _ClassVar[int]
    TURN_FIELD_NUMBER: _ClassVar[int]
    SEAT_FIELD_NUMBER: _ClassVar[int]
    SPAN_FIELD_NUMBER: _ClassVar[int]
    HEARD_FIELD_NUMBER: _ClassVar[int]
    ANSWER_FIELD_NUMBER: _ClassVar[int]
    NPC_ID_FIELD_NUMBER: _ClassVar[int]
    id: str
    message_id: str
    turn: int
    seat: str
    span: str
    heard: _containers.RepeatedScalarFieldContainer[str]
    answer: str
    npc_id: str
    def __init__(self, id: _Optional[str] = ..., message_id: _Optional[str] = ..., turn: _Optional[int] = ..., seat: _Optional[str] = ..., span: _Optional[str] = ..., heard: _Optional[_Iterable[str]] = ..., answer: _Optional[str] = ..., npc_id: _Optional[str] = ...) -> None: ...

class MessageReply(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    MESSAGE_ID_FIELD_NUMBER: _ClassVar[int]
    TURN_FIELD_NUMBER: _ClassVar[int]
    SEAT_FIELD_NUMBER: _ClassVar[int]
    SPAN_FIELD_NUMBER: _ClassVar[int]
    HEARD_FIELD_NUMBER: _ClassVar[int]
    STATUS_FIELD_NUMBER: _ClassVar[int]
    INTENT_IDS_FIELD_NUMBER: _ClassVar[int]
    CLARIFICATION_FIELD_NUMBER: _ClassVar[int]
    id: str
    message_id: str
    turn: int
    seat: str
    span: str
    heard: _containers.RepeatedScalarFieldContainer[str]
    status: str
    intent_ids: _containers.RepeatedScalarFieldContainer[str]
    clarification: bool
    def __init__(self, id: _Optional[str] = ..., message_id: _Optional[str] = ..., turn: _Optional[int] = ..., seat: _Optional[str] = ..., span: _Optional[str] = ..., heard: _Optional[_Iterable[str]] = ..., status: _Optional[str] = ..., intent_ids: _Optional[_Iterable[str]] = ..., clarification: _Optional[bool] = ...) -> None: ...

class HeldDeparture(_message.Message):
    __slots__ = ()
    ACTOR_FIELD_NUMBER: _ClassVar[int]
    ROUTE_ID_FIELD_NUMBER: _ClassVar[int]
    DESTINATION_ID_FIELD_NUMBER: _ClassVar[int]
    VETO_IDS_FIELD_NUMBER: _ClassVar[int]
    actor: str
    route_id: str
    destination_id: str
    veto_ids: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, actor: _Optional[str] = ..., route_id: _Optional[str] = ..., destination_id: _Optional[str] = ..., veto_ids: _Optional[_Iterable[str]] = ...) -> None: ...

class StayVeto(_message.Message):
    __slots__ = ()
    ACTOR_FIELD_NUMBER: _ClassVar[int]
    AGREED_ROUTE_IDS_FIELD_NUMBER: _ClassVar[int]
    actor: str
    agreed_route_ids: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, actor: _Optional[str] = ..., agreed_route_ids: _Optional[_Iterable[str]] = ...) -> None: ...

class Declaration(_message.Message):
    __slots__ = ()
    ACTOR_FIELD_NUMBER: _ClassVar[int]
    SPAN_FIELD_NUMBER: _ClassVar[int]
    KIND_FIELD_NUMBER: _ClassVar[int]
    ABILITY_ID_FIELD_NUMBER: _ClassVar[int]
    actor: str
    span: str
    kind: str
    ability_id: str
    def __init__(self, actor: _Optional[str] = ..., span: _Optional[str] = ..., kind: _Optional[str] = ..., ability_id: _Optional[str] = ...) -> None: ...

class ClarificationDraft(_message.Message):
    __slots__ = ()
    SEAT_FIELD_NUMBER: _ClassVar[int]
    SPAN_FIELD_NUMBER: _ClassVar[int]
    QUESTION_FIELD_NUMBER: _ClassVar[int]
    OPTIONS_FIELD_NUMBER: _ClassVar[int]
    seat: str
    span: str
    question: str
    options: _containers.RepeatedCompositeFieldContainer[ClarificationOption]
    def __init__(self, seat: _Optional[str] = ..., span: _Optional[str] = ..., question: _Optional[str] = ..., options: _Optional[_Iterable[_Union[ClarificationOption, _Mapping]]] = ...) -> None: ...

class ClarificationOption(_message.Message):
    __slots__ = ()
    LABEL_FIELD_NUMBER: _ClassVar[int]
    INTENT_FIELD_NUMBER: _ClassVar[int]
    label: str
    intent: TurnPlanIntent
    def __init__(self, label: _Optional[str] = ..., intent: _Optional[_Union[TurnPlanIntent, _Mapping]] = ...) -> None: ...

class Clarification(_message.Message):
    __slots__ = ()
    SEAT_FIELD_NUMBER: _ClassVar[int]
    QUESTION_FIELD_NUMBER: _ClassVar[int]
    READINGS_FIELD_NUMBER: _ClassVar[int]
    OPTION_INTENTS_FIELD_NUMBER: _ClassVar[int]
    seat: str
    question: str
    readings: _containers.RepeatedScalarFieldContainer[str]
    option_intents: _containers.RepeatedCompositeFieldContainer[TurnPlanIntent]
    def __init__(self, seat: _Optional[str] = ..., question: _Optional[str] = ..., readings: _Optional[_Iterable[str]] = ..., option_intents: _Optional[_Iterable[_Union[TurnPlanIntent, _Mapping]]] = ...) -> None: ...

class SceneChange(_message.Message):
    __slots__ = ()
    LOCATION_ID_FIELD_NUMBER: _ClassVar[int]
    SCENE_ID_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    location_id: str
    scene_id: str
    reason: str
    def __init__(self, location_id: _Optional[str] = ..., scene_id: _Optional[str] = ..., reason: _Optional[str] = ...) -> None: ...

class EntityMove(_message.Message):
    __slots__ = ()
    ENTITY_ID_FIELD_NUMBER: _ClassVar[int]
    LOCATION_ID_FIELD_NUMBER: _ClassVar[int]
    NAVIGATION_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    entity_id: str
    location_id: str
    navigation: Navigation
    reason: str
    def __init__(self, entity_id: _Optional[str] = ..., location_id: _Optional[str] = ..., navigation: _Optional[_Union[Navigation, _Mapping]] = ..., reason: _Optional[str] = ...) -> None: ...

class Spawn(_message.Message):
    __slots__ = ()
    KIND_FIELD_NUMBER: _ClassVar[int]
    NPC_ID_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    WARES_FIELD_NUMBER: _ClassVar[int]
    ITEM_FIELD_NUMBER: _ClassVar[int]
    SCENE_ID_FIELD_NUMBER: _ClassVar[int]
    NPC_FIELD_NUMBER: _ClassVar[int]
    RANK_FIELD_NUMBER: _ClassVar[int]
    MONSTER_ID_FIELD_NUMBER: _ClassVar[int]
    kind: str
    npc_id: str
    reason: str
    wares: _containers.RepeatedCompositeFieldContainer[SpawnedWare]
    item: SpawnedItem
    scene_id: str
    npc: SpawnedNpc
    rank: str
    monster_id: str
    def __init__(self, kind: _Optional[str] = ..., npc_id: _Optional[str] = ..., reason: _Optional[str] = ..., wares: _Optional[_Iterable[_Union[SpawnedWare, _Mapping]]] = ..., item: _Optional[_Union[SpawnedItem, _Mapping]] = ..., scene_id: _Optional[str] = ..., npc: _Optional[_Union[SpawnedNpc, _Mapping]] = ..., rank: _Optional[str] = ..., monster_id: _Optional[str] = ...) -> None: ...

class SpawnedNpc(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    ARCHETYPE_FIELD_NUMBER: _ClassVar[int]
    WANT_FIELD_NUMBER: _ClassVar[int]
    FEAR_FIELD_NUMBER: _ClassVar[int]
    BOUNDARY_FIELD_NUMBER: _ClassVar[int]
    VOICE_FIELD_NUMBER: _ClassVar[int]
    id: str
    name: str
    archetype: str
    want: str
    fear: str
    boundary: str
    voice: str
    def __init__(self, id: _Optional[str] = ..., name: _Optional[str] = ..., archetype: _Optional[str] = ..., want: _Optional[str] = ..., fear: _Optional[str] = ..., boundary: _Optional[str] = ..., voice: _Optional[str] = ...) -> None: ...

class Place(_message.Message):
    __slots__ = ()
    LOCATION_ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    FROM_LOCATION_ID_FIELD_NUMBER: _ClassVar[int]
    CONNECTION_FIELD_NUMBER: _ClassVar[int]
    TRAVEL_HOURS_FIELD_NUMBER: _ClassVar[int]
    DANGER_TIER_FIELD_NUMBER: _ClassVar[int]
    SCENE_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    location_id: str
    name: str
    from_location_id: str
    connection: str
    travel_hours: float
    danger_tier: int
    scene: PlaceScene
    reason: str
    def __init__(self, location_id: _Optional[str] = ..., name: _Optional[str] = ..., from_location_id: _Optional[str] = ..., connection: _Optional[str] = ..., travel_hours: _Optional[float] = ..., danger_tier: _Optional[int] = ..., scene: _Optional[_Union[PlaceScene, _Mapping]] = ..., reason: _Optional[str] = ...) -> None: ...

class PlaceScene(_message.Message):
    __slots__ = ()
    SCENE_ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    QUESTION_FIELD_NUMBER: _ClassVar[int]
    SENSORY_FRAME_FIELD_NUMBER: _ClassVar[int]
    DESCRIPTION_FIELD_NUMBER: _ClassVar[int]
    MOOD_FIELD_NUMBER: _ClassVar[int]
    GM_NOTES_FIELD_NUMBER: _ClassVar[int]
    scene_id: str
    name: str
    question: str
    sensory_frame: str
    description: str
    mood: str
    gm_notes: str
    def __init__(self, scene_id: _Optional[str] = ..., name: _Optional[str] = ..., question: _Optional[str] = ..., sensory_frame: _Optional[str] = ..., description: _Optional[str] = ..., mood: _Optional[str] = ..., gm_notes: _Optional[str] = ...) -> None: ...

class Subscription(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    WHEN_FIELD_NUMBER: _ClassVar[int]
    THEN_FIELD_NUMBER: _ClassVar[int]
    CHANCE_FIELD_NUMBER: _ClassVar[int]
    REPEAT_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    id: str
    when: TriggerWhen
    then: _containers.RepeatedCompositeFieldContainer[TriggerAction]
    chance: int
    repeat: bool
    reason: str
    def __init__(self, id: _Optional[str] = ..., when: _Optional[_Union[TriggerWhen, _Mapping]] = ..., then: _Optional[_Iterable[_Union[TriggerAction, _Mapping]]] = ..., chance: _Optional[int] = ..., repeat: _Optional[bool] = ..., reason: _Optional[str] = ...) -> None: ...

class TriggerWhen(_message.Message):
    __slots__ = ()
    ON_FIELD_NUMBER: _ClassVar[int]
    EVERY_FIELD_NUMBER: _ClassVar[int]
    LOCATION_ID_FIELD_NUMBER: _ClassVar[int]
    SCENE_ID_FIELD_NUMBER: _ClassVar[int]
    FEATURE_ID_FIELD_NUMBER: _ClassVar[int]
    TABLE_ID_FIELD_NUMBER: _ClassVar[int]
    on: str
    every: int
    location_id: str
    scene_id: str
    feature_id: str
    table_id: str
    def __init__(self, on: _Optional[str] = ..., every: _Optional[int] = ..., location_id: _Optional[str] = ..., scene_id: _Optional[str] = ..., feature_id: _Optional[str] = ..., table_id: _Optional[str] = ...) -> None: ...

class TriggerAction(_message.Message):
    __slots__ = ()
    DO_FIELD_NUMBER: _ClassVar[int]
    TABLE_ID_FIELD_NUMBER: _ClassVar[int]
    NPC_ID_FIELD_NUMBER: _ClassVar[int]
    do: str
    table_id: str
    npc_id: str
    def __init__(self, do: _Optional[str] = ..., table_id: _Optional[str] = ..., npc_id: _Optional[str] = ...) -> None: ...

class SpawnedWare(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    PRICE_FIELD_NUMBER: _ClassVar[int]
    CATEGORY_FIELD_NUMBER: _ClassVar[int]
    id: str
    name: str
    price: int
    category: str
    def __init__(self, id: _Optional[str] = ..., name: _Optional[str] = ..., price: _Optional[int] = ..., category: _Optional[str] = ...) -> None: ...

class SpawnedItem(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    QUANTITY_FIELD_NUMBER: _ClassVar[int]
    id: str
    name: str
    quantity: int
    def __init__(self, id: _Optional[str] = ..., name: _Optional[str] = ..., quantity: _Optional[int] = ...) -> None: ...

class TableActions(_message.Message):
    __slots__ = ()
    ROLLS_FIELD_NUMBER: _ClassVar[int]
    REVEALS_FIELD_NUMBER: _ClassVar[int]
    INVENTIONS_FIELD_NUMBER: _ClassVar[int]
    APPLY_EFFECTS_FIELD_NUMBER: _ClassVar[int]
    END_EFFECTS_FIELD_NUMBER: _ClassVar[int]
    PASS_TIME_FIELD_NUMBER: _ClassVar[int]
    rolls: _containers.RepeatedCompositeFieldContainer[TableRoll]
    reveals: _containers.RepeatedCompositeFieldContainer[TableReveal]
    inventions: _containers.RepeatedCompositeFieldContainer[TableInvention]
    apply_effects: _containers.RepeatedCompositeFieldContainer[AgentEffect]
    end_effects: _containers.RepeatedCompositeFieldContainer[EndEffect]
    pass_time: PassTime
    def __init__(self, rolls: _Optional[_Iterable[_Union[TableRoll, _Mapping]]] = ..., reveals: _Optional[_Iterable[_Union[TableReveal, _Mapping]]] = ..., inventions: _Optional[_Iterable[_Union[TableInvention, _Mapping]]] = ..., apply_effects: _Optional[_Iterable[_Union[AgentEffect, _Mapping]]] = ..., end_effects: _Optional[_Iterable[_Union[EndEffect, _Mapping]]] = ..., pass_time: _Optional[_Union[PassTime, _Mapping]] = ...) -> None: ...

class TableRoll(_message.Message):
    __slots__ = ()
    TABLE_ID_FIELD_NUMBER: _ClassVar[int]
    RUMORS_FIELD_NUMBER: _ClassVar[int]
    ACTOR_ID_FIELD_NUMBER: _ClassVar[int]
    REVEAL_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    table_id: str
    rumors: bool
    actor_id: str
    reveal: bool
    reason: str
    def __init__(self, table_id: _Optional[str] = ..., rumors: _Optional[bool] = ..., actor_id: _Optional[str] = ..., reveal: _Optional[bool] = ..., reason: _Optional[str] = ...) -> None: ...

class TableReveal(_message.Message):
    __slots__ = ()
    ROLL_SEQ_FIELD_NUMBER: _ClassVar[int]
    roll_seq: int
    def __init__(self, roll_seq: _Optional[int] = ...) -> None: ...

class TableInvention(_message.Message):
    __slots__ = ()
    ROLL_SEQ_FIELD_NUMBER: _ClassVar[int]
    EFFECT_FIELD_NUMBER: _ClassVar[int]
    roll_seq: int
    effect: TableEffect
    def __init__(self, roll_seq: _Optional[int] = ..., effect: _Optional[_Union[TableEffect, _Mapping]] = ...) -> None: ...

class TableEffect(_message.Message):
    __slots__ = ()
    NAME_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    TARGET_FIELD_NUMBER: _ClassVar[int]
    DURATION_MINUTES_FIELD_NUMBER: _ClassVar[int]
    ENDS_WHEN_FIELD_NUMBER: _ClassVar[int]
    name: str
    text: str
    target: str
    duration_minutes: int
    ends_when: str
    def __init__(self, name: _Optional[str] = ..., text: _Optional[str] = ..., target: _Optional[str] = ..., duration_minutes: _Optional[int] = ..., ends_when: _Optional[str] = ...) -> None: ...

class AgentEffect(_message.Message):
    __slots__ = ()
    NAME_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    TARGET_FIELD_NUMBER: _ClassVar[int]
    DURATION_MINUTES_FIELD_NUMBER: _ClassVar[int]
    ENDS_WHEN_FIELD_NUMBER: _ClassVar[int]
    name: str
    text: str
    target: EffectTarget
    duration_minutes: int
    ends_when: str
    def __init__(self, name: _Optional[str] = ..., text: _Optional[str] = ..., target: _Optional[_Union[EffectTarget, _Mapping]] = ..., duration_minutes: _Optional[int] = ..., ends_when: _Optional[str] = ...) -> None: ...

class EffectTarget(_message.Message):
    __slots__ = ()
    KIND_FIELD_NUMBER: _ClassVar[int]
    ID_FIELD_NUMBER: _ClassVar[int]
    kind: str
    id: str
    def __init__(self, kind: _Optional[str] = ..., id: _Optional[str] = ...) -> None: ...

class EndEffect(_message.Message):
    __slots__ = ()
    EFFECT_ID_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    effect_id: str
    reason: str
    def __init__(self, effect_id: _Optional[str] = ..., reason: _Optional[str] = ...) -> None: ...

class PassTime(_message.Message):
    __slots__ = ()
    MINUTES_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    minutes: int
    reason: str
    def __init__(self, minutes: _Optional[int] = ..., reason: _Optional[str] = ...) -> None: ...

class NarratorCue(_message.Message):
    __slots__ = ()
    FOCUS_FIELD_NUMBER: _ClassVar[int]
    SPOTLIGHT_FIELD_NUMBER: _ClassVar[int]
    PACING_FIELD_NUMBER: _ClassVar[int]
    AMBIENCE_FIELD_NUMBER: _ClassVar[int]
    focus: str
    spotlight: _containers.RepeatedScalarFieldContainer[str]
    pacing: str
    ambience: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, focus: _Optional[str] = ..., spotlight: _Optional[_Iterable[str]] = ..., pacing: _Optional[str] = ..., ambience: _Optional[_Iterable[str]] = ...) -> None: ...
