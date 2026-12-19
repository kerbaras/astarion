from google.protobuf.internal import containers as _containers
from google.protobuf import descriptor as _descriptor
from google.protobuf import message as _message
from collections.abc import Iterable as _Iterable, Mapping as _Mapping
from typing import ClassVar as _ClassVar, Optional as _Optional, Union as _Union

DESCRIPTOR: _descriptor.FileDescriptor

class CueSheet(_message.Message):
    __slots__ = ()
    FREE_CUES_FIELD_NUMBER: _ClassVar[int]
    GATED_CUES_FIELD_NUMBER: _ClassVar[int]
    free_cues: _containers.RepeatedScalarFieldContainer[str]
    gated_cues: _containers.RepeatedCompositeFieldContainer[GatedCue]
    def __init__(self, free_cues: _Optional[_Iterable[str]] = ..., gated_cues: _Optional[_Iterable[_Union[GatedCue, _Mapping]]] = ...) -> None: ...

class GatedCue(_message.Message):
    __slots__ = ()
    ID_FIELD_NUMBER: _ClassVar[int]
    TRIGGER_FIELD_NUMBER: _ClassVar[int]
    REQUIRED_CHECK_FIELD_NUMBER: _ClassVar[int]
    SECRET_FIELD_NUMBER: _ClassVar[int]
    id: str
    trigger: str
    required_check: str
    secret: str
    def __init__(self, id: _Optional[str] = ..., trigger: _Optional[str] = ..., required_check: _Optional[str] = ..., secret: _Optional[str] = ...) -> None: ...
